const clone = value => JSON.parse(JSON.stringify(value));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function equal(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (!((Array.isArray(left) && Array.isArray(right)) || (object(left) && object(right)))) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && equal(left[key], right[key]));
}

// The common revision distinguishes an untouched field from an intentional edit.
// If both devices change the same field, the edit committed later wins.
function mergeValue(local, remote, base, slots = false) {
  if (equal(local, base)) return remote;
  if (equal(remote, base) || equal(local, remote)) return local;
  const arrays = slots && Array.isArray(local) && Array.isArray(remote) && Array.isArray(base);
  if (!arrays && !(object(local) && object(remote) && (base === undefined || object(base)))) return local;
  const entries = Object.entries({...base, ...remote, ...local}).flatMap(([key]) => {
    const value = mergeValue(local[key], remote[key], base?.[key], slots);
    return value === undefined ? [] : [[key, value]];
  });
  return arrays ? Object.assign([], Object.fromEntries(entries)) : Object.fromEntries(entries);
}

const logKey = entry => entry.id || [entry.date, entry.subj, entry.min, entry.key || ''].join('|');
const lists = {events: 'ev:', log: 'log:', memos: 'memo:', files: 'file:', subjects: 'subj:', xpLog: 'xp:'};
const special = new Set([...Object.keys(lists), 'del', 'topics', 'planAt', 'planDone', 'schedX', 'updatedAt']);

function mergeList(local, remote, base, tombstones, prefix, key = entry => entry.id) {
  const map = entries => new Map((entries || []).map(entry => [key(entry), entry]));
  const L = map(local), R = map(remote), B = map(base);
  return [...new Set([...R.keys(), ...L.keys()])].flatMap(id => {
    if (Object.hasOwn(tombstones, prefix + id)) return [];
    const value = mergeValue(L.get(id), R.get(id), B.get(id));
    return value === undefined ? [] : [value];
  });
}

function reconcileRewards(state) {
  if (state.timer && state.del['tm:' + (state.timer.id || state.timer.start)]) state.timer = null;
  const references = new Map([
    ...state.events.map(event => ['event:' + event.id, event.xp]),
    ...Object.values(state.topics).flat().map(topic => ['topic:' + topic.id, topic.xp]),
  ]);
  state.xpLog = state.xpLog.filter(reward => !references.has(reward.source) || references.get(reward.source) === reward.id);
  // A subject deleted on one device must not regain a new exam or class slot from the other.
  const removed = id => Object.hasOwn(state.del, 'subj:' + id);
  for (const event of state.events) {
    if (removed(event.subj)) state.del['ev:' + event.id] = state.del['subj:' + event.subj];
  }
  state.events = state.events.filter(event => !removed(event.subj));
  if (state.sched) state.sched = Object.fromEntries(Object.entries(state.sched)
    .map(([day, slots]) => [day, slots.map(id => removed(id) ? '' : id)]));
  return state;
}

export function mergeChanges(local, remote, base, mergeStates) {
  if (!base || (local.resetAt || 0) !== (remote.resetAt || 0) ||
      local.setup !== remote.setup || (local.resetAt || 0) !== (base.resetAt || 0)) {
    return reconcileRewards(clone(mergeStates(local, remote)));
  }
  const merged = {...remote, updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0)};
  for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
    if (special.has(key)) continue;
    const value = mergeValue(local[key], remote[key], base[key], key === 'avail' || key === 'sched');
    if (value === undefined) delete merged[key];
    else merged[key] = value;
  }
  merged.del = {...remote.del, ...local.del};
  for (const [field, prefix] of Object.entries(lists)) {
    merged[field] = mergeList(local[field], remote[field], base[field], merged.del, prefix, field === 'log' ? logKey : undefined);
  }
  merged.topics = Object.fromEntries([...new Set([...Object.keys(remote.topics), ...Object.keys(local.topics)])]
    .map(id => [id, mergeList(local.topics[id], remote.topics[id], base.topics?.[id], merged.del, 'tp:')]));
  if (local.schedX || remote.schedX) {
    const before = new Set(base.schedX), left = new Set(local.schedX), right = new Set(remote.schedX);
    merged.schedX = [...new Set([...right, ...left])]
      .filter(name => before.has(name) ? left.has(name) && right.has(name) : true);
  }
  merged.planDone = {};
  merged.planAt = {...remote.planAt};
  for (const day of new Set([...Object.keys(remote.planDone), ...Object.keys(local.planDone)])) {
    const left = local.planDone[day] || [], right = remote.planDone[day] || [];
    merged.planDone[day] = [...new Set([...right, ...left])].filter(key =>
      local.planAt[key] !== base.planAt[key] ? left.includes(key) : right.includes(key));
  }
  for (const [key, time] of Object.entries(local.planAt)) {
    if (time !== base.planAt[key]) merged.planAt[key] = time;
  }
  return reconcileRewards(merged);
}

// Only server snapshots advance the shared revision. A transaction rebases
// each durable local draft on the latest revision, including concurrent edits.
export function createAccountSync({read, write, merge, transact, status}) {
  let active = true, online = false, busy = false, latest = null, timer = null;
  let submitted = null;

  function schedule(delay = 700) {
    clearTimeout(timer);
    if (active && online && !busy && read().pending) timer = setTimeout(flush, delay);
  }

  function accept() {
    const current = read();
    if (!latest || busy || current.pending || latest.revision <= current.revision) return;
    write({...current, ...latest, base: latest.state, pending: false});
  }

  async function flush() {
    clearTimeout(timer);
    if (!active || !online || busy || !read().pending) return;
    busy = true;
    const draft = read();
    const state = clone(draft.state);
    submitted = {id: draft.mutation, state};
    status('saving');
    try {
      const saved = await transact(remote => {
        const receipts = remote?.receipts || [];
        if (draft.mutation && receipts.includes(draft.mutation)) return remote;
        const combined = remote && remote.revision !== draft.revision
          ? merge(state, remote.state, receipts.includes(draft.sending?.id) ? draft.sending.state : draft.base)
          : state;
        if (remote && equal({...combined, updatedAt: 0}, {...remote.state, updatedAt: 0})) return remote;
        return {state: combined, revision: (remote?.revision || 0) + 1,
          receipts: draft.mutation ? [...receipts, draft.mutation].slice(-128) : receipts};
      });
      if (!active) return;
      const current = read();
      const pending = current !== draft;
      const next = pending ? merge(current.state, saved.state, state) : saved.state;
      write({...current, revision: saved.revision, base: saved.state, state: next, pending, sending: undefined,
        mutation: pending ? current.mutation : undefined});
      busy = false;
      submitted = null;
      accept();
      status(online ? 'ready' : 'offline');
      schedule();
    } catch (error) {
      if (!active) return;
      busy = false;
      submitted = null;
      const temporary = ['unavailable', 'aborted', 'deadline-exceeded'].includes(error.code);
      status(error.code === 'large' ? 'full' : online && !temporary ? 'error' : 'offline');
      if (temporary) schedule(15000);
    }
  }

  return {
    receive(record) {
      if (!active) return;
      online = true;
      if (record && (!latest || record.revision > latest.revision)) latest = record;
      accept();
      status(busy ? 'saving' : 'ready');
      schedule();
    },
    offline() {
      online = false;
      clearTimeout(timer);
      status('offline');
    },
    changed: schedule,
    submitted: () => submitted,
    flush,
    stop() {
      active = false;
      clearTimeout(timer);
    },
  };
}

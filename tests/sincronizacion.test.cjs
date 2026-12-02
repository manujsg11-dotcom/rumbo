const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');
const exportArtifact = require('../scripts/export-artifact.cjs');

const web = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const mergeCode = web.slice(web.indexOf('const logKey='), web.indexOf('const sameData='));
const mergeStates = vm.runInNewContext(mergeCode + '\nmergeStates', {tmKey: timer => 'tm:' + timer.id});
const empty = () => ({state: null, base: null, revision: 0, pending: false});
const initial = {
  setup: true, updatedAt: 1, resetAt: 0, notes: {}, avail: [30], name: 'Prueba',
  events: [], log: [], memos: [], files: [], subjects: [], xpLog: [], topics: {},
  del: {}, planAt: {}, planDone: {}, perfect: {}, timer: null,
};

async function fixture(t, data = initial) {
  const {createAccountSync, mergeChanges} = await import('../sync-core.mjs');
  const merge = (local, remote, base) => mergeChanges(local, remote, base, mergeStates);
  let remote = data ? {state: data, revision: 1} : null;
  let writes = 0;
  const listeners = new Set();
  const transact = async update => {
    const next = update(remote);
    if (next !== remote) {
      remote = next;
      writes++;
      for (const sync of listeners) sync.receive(remote);
    }
    return remote;
  };
  function device(saved = empty(), commit = transact) {
    let profile = saved, phase;
    const sync = createAccountSync({
      read: () => profile,
      write: next => {profile = next;},
      merge, transact: commit,
      status: next => {phase = next;},
    });
    const attach = () => {listeners.add(sync);sync.receive(remote);};
    const disconnect = () => {listeners.delete(sync);sync.offline();};
    const stop = () => {listeners.delete(sync);sync.stop();};
    t.after(stop);
    return {
      get profile() {return profile;},
      get phase() {return phase;},
      edit(state, mutation) {profile = {...profile, state, mutation, pending: true};sync.changed();},
      flush: sync.flush, attach, disconnect, stop,
    };
  }
  return {device, transact, get writes() {return writes;}};
}

test('un dispositivo vacío recupera el plan sin escribir en Firestore', async t => {
  const f = await fixture(t);
  const phone = f.device();
  phone.attach();
  assert.deepEqual(phone.profile.state, initial);
  assert.equal(phone.profile.pending, false);
  assert.equal(phone.phase, 'ready');
  await phone.flush();
  assert.equal(f.writes, 0);
});

test('las ediciones de dispositivos desconectados se reúnen tras recargar e iniciar sesión', async t => {
  const f = await fixture(t);
  const pc = f.device(), phone = f.device();
  pc.attach();
  phone.attach();
  phone.disconnect();
  phone.edit({...phone.profile.state, updatedAt: 3, notes: {fis: 'Repasar órbitas'},
    events: [{id: 'fis', u: 3}]});
  await phone.flush();
  assert.equal(f.writes, 0);
  const saved = JSON.parse(JSON.stringify(phone.profile));
  phone.stop();

  pc.edit({...pc.profile.state, updatedAt: 2, name: 'Manuel', notes: {mat: 'Derivadas'},
    events: [{id: 'mat', u: 2}]});
  await pc.flush();
  const reopened = f.device(saved);
  reopened.attach();
  await reopened.flush();
  assert.equal(reopened.profile.pending, false);
  assert.equal(pc.profile.state.name, 'Manuel');
  assert.deepEqual(pc.profile.state.notes, {fis: 'Repasar órbitas', mat: 'Derivadas'});
  assert.deepEqual(Array.from(pc.profile.state.events, event => event.id).sort(), ['fis', 'mat']);
  assert.equal(f.writes, 2);
});

test('una edición hecha mientras se sube otra permanece pendiente', async t => {
  const f = await fixture(t);
  let release;
  const held = new Promise(resolve => {release = resolve;});
  const pc = f.device(empty(), async update => {await held;return f.transact(update);});
  pc.attach();
  pc.edit({...pc.profile.state, name: 'Manuel', updatedAt: 2});
  const saving = pc.flush();
  pc.edit({...pc.profile.state, notes: {mat: 'Pendiente'}, updatedAt: 3});
  release();
  await saving;
  assert.equal(pc.profile.pending, true);
  await pc.flush();
  assert.deepEqual(pc.profile.state.notes, {mat: 'Pendiente'});
  assert.equal(pc.profile.pending, false);
});

test('un fallo de permiso conserva los cambios; un reintento los sube una sola vez', async t => {
  const f = await fixture(t, null);
  let allowed = false;
  const pc = f.device(empty(), update => {
    if (!allowed) throw Object.assign(new Error('permission denied'), {code: 'permission-denied'});
    return f.transact(update);
  });
  pc.attach();
  pc.edit(initial);
  await pc.flush();
  assert.equal(pc.phase, 'error');
  assert.equal(pc.profile.pending, true);
  allowed = true;
  await pc.flush();
  assert.equal(pc.profile.pending, false);
  assert.equal(f.writes, 1);
});

test('el borrado de datos prevalece sobre una copia sin conexión', async t => {
  const f = await fixture(t);
  const pc = f.device(), phone = f.device();
  pc.attach();
  phone.attach();
  phone.disconnect();
  phone.edit({...initial, updatedAt: 6, events: [{id: 'viejo', u: 6}]});
  pc.edit({...initial, setup: false, resetAt: 5, updatedAt: 5});
  await pc.flush();
  phone.attach();
  await phone.flush();
  assert.equal(phone.profile.state.setup, false);
  assert.equal(phone.profile.state.events.length, 0);
  assert.equal(f.writes, 1);
});

test('una sesión activa sobrevive a una edición en el otro dispositivo', async t => {
  const f = await fixture(t);
  const pc = f.device(), phone = f.device();
  pc.attach();
  phone.attach();
  phone.disconnect();
  const timer = {id: 'estudio', start: 5};
  pc.edit({...pc.profile.state, updatedAt: 2, timer});
  await pc.flush();
  phone.edit({...phone.profile.state, updatedAt: 3, name: 'Otro nombre'});
  phone.attach();
  await phone.flush();
  assert.deepEqual(phone.profile.state.timer, timer);

  pc.disconnect();
  pc.edit({...pc.profile.state, updatedAt: 5, name: 'Nombre del PC'});
  phone.edit({...phone.profile.state, updatedAt: 4, timer: null, del: {'tm:estudio': 4}});
  await phone.flush();
  pc.attach();
  await pc.flush();
  assert.equal(pc.profile.state.timer, null);
});

test('la respuesta de una escritura anterior no reemplaza el perfil al cambiar de cuenta', async t => {
  const f = await fixture(t);
  let release;
  const held = new Promise(resolve => {release = resolve;});
  const pc = f.device(empty(), async update => {await held;return f.transact(update);});
  pc.attach();
  pc.edit({...pc.profile.state, name: 'Cuenta A', updatedAt: 2});
  const saving = pc.flush();
  pc.stop();
  release();
  await saving;
  assert.equal(pc.profile.pending, true);
  const other = f.device();
  assert.equal(other.profile.state, null);
});

test('dos campos del mismo examen, casillas de horario y ajustes PAU se combinan', async t => {
  const common = {...initial, events: [{id: 'control', title: 'Control', grade: null, effort: null}],
    sched: {1: ['mat', '', '']}, pau: {esp: {fis: '', ing: ''}, w: {fis: 0.2}}};
  const f = await fixture(t, common);
  const pc = f.device(), phone = f.device();
  pc.attach();phone.attach();
  pc.edit({...common, events: [{...common.events[0], title: 'Control de ecuaciones', u: 9}],
    sched: {1: ['mat', 'fis', '']}, pau: {esp: {fis: '8', ing: ''}, w: {fis: 0.2}}});
  phone.edit({...common, events: [{...common.events[0], grade: 9, effort: 4, u: 2}],
    sched: {1: ['mat', '', 'ing']}, pau: {esp: {fis: '', ing: '7'}, w: {fis: 0.1}}});
  await Promise.all([pc.flush(), phone.flush()]);
  assert.deepEqual(pc.profile.state.events, [{id: 'control', title: 'Control de ecuaciones', grade: 9, effort: 4, u: 2}]);
  assert.deepEqual(pc.profile.state.sched, {1: ['mat', 'fis', 'ing']});
  assert.deepEqual(pc.profile.state.pau, {esp: {fis: '8', ing: '7'}, w: {fis: 0.1}});
});

test('una modificación del mismo campo se resuelve por orden de confirmación, aunque un reloj esté atrasado', async t => {
  const f = await fixture(t);
  const first = f.device(), second = f.device();
  first.attach();second.attach();
  first.edit({...initial, name: 'Primero', updatedAt: 90000});
  second.edit({...initial, name: 'Segundo', updatedAt: 2});
  await first.flush();await second.flush();
  assert.equal(first.profile.state.name, 'Segundo');
  assert.equal(second.profile.state.name, 'Segundo');
});

test('una confirmación perdida al cerrar no vuelve a aplicar el borrador sobre una edición posterior', async t => {
  const f = await fixture(t);
  const closed = f.device(empty(), async update => {
    await f.transact(update);
    throw Object.assign(new Error('Se cerró la conexión tras confirmar'), {code: 'unavailable'});
  });
  const second = f.device();
  closed.attach();second.attach();
  closed.edit({...initial, name: 'Primero'}, 'mutation-a');
  await closed.flush();
  const draft = structuredClone(closed.profile);
  closed.stop();
  second.edit({...second.profile.state, name: 'Segundo'}, 'mutation-b');
  await second.flush();
  const reopened = f.device(draft);
  reopened.attach();
  await reopened.flush();
  assert.equal(reopened.profile.state.name, 'Segundo');
  assert.equal(reopened.profile.pending, false);
  assert.equal(f.writes, 2);
});

test('repetir el estado con un sello de tiempo distinto evita una escritura redundante', async t => {
  const f = await fixture(t);
  const first = f.device();
  first.attach();
  first.edit({...initial, updatedAt: 99});
  await first.flush();
  assert.equal(f.writes, 0);
  assert.equal(first.profile.pending, false);
});

test('un examen borrado no reaparece y un tema dominado simultáneamente concede XP una vez', async t => {
  const common = {...initial, events: [{id: 'control', title: 'Control'}], topics: {mat: [{id: 'tema', done: false}]}};
  const f = await fixture(t, common);
  const pc = f.device(), phone = f.device();
  pc.attach();phone.attach();
  pc.edit({...common, del: {'ev:control': 7}, events: [], topics: {mat: [{id: 'tema', done: true, xp: 'pc'}]},
    xpLog: [{id: 'pc', v: 10, source: 'topic:tema'}]});
  phone.edit({...common, events: [{id: 'control', title: 'Editado antes de recibir el borrado'}],
    topics: {mat: [{id: 'tema', done: true, xp: 'phone'}]}, xpLog: [{id: 'phone', v: 10, source: 'topic:tema'}]});
  await pc.flush();await phone.flush();
  assert.deepEqual(phone.profile.state.events, []);
  assert.deepEqual(phone.profile.state.xpLog, [{id: 'phone', v: 10, source: 'topic:tema'}]);
  assert.equal(phone.profile.state.topics.mat[0].done, true);
});

test('el fragmento de Claude excluye el módulo de Firebase', () => {
  assert.match(web, /type="module" src="\.\/sync-web\.mjs\?v=\d+"/);
  assert.doesNotMatch(exportArtifact(web), /sync-web\.mjs|firestore\.rules/);
});

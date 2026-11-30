const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');
const exportArtifact = require('../scripts/export-artifact.cjs');

process.env.TZ = 'Europe/Madrid';
const web = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const artifact = exportArtifact(web);
const today = '2026-11-30';
const subjects = ['mat', 'ing', 'fil'].map(id => ({id, name: id, color: '#2f7cf6', target: null}));
const date = offset => new Date(Date.UTC(2026, 10, 30 + offset)).toISOString().slice(0, 10);
const event = (id, min, offset, extra = {}) => ({
  id, hours: min === null ? null : min / 60, date: date(offset), kind: 'examen',
  subj: 'mat', title: id, grade: null, done: false, temas: 1, level: 'normal', ...extra,
});
const log = (id, min, offset = 0, extra = {}) => ({
  id, date: date(offset), min, subj: 'mat', ...extra,
});
const raw = value => JSON.parse(JSON.stringify(value));
const academic = P => P.blocks.filter(b => b.eventId && !b.optional && !b.active);

function app(state = {}, {html = web, manifest = true, claude} = {}) {
  let now = new Date(today + 'T10:00:00').getTime();
  const elements = new Map();
  const makeElement = () => {
    const classes = new Set();
    return {
      innerHTML: '', value: '', children: [], dataset: {}, style: {},
      querySelector: () => null, addEventListener() {},
      classList: {
        toggle: (c, on) => on ? classes.add(c) : classes.delete(c),
        add: (...cs) => cs.forEach(c => classes.add(c)),
        remove: (...cs) => cs.forEach(c => classes.delete(c)),
        contains: c => classes.has(c),
      },
    };
  };
  const selector = key => {
    if (key === 'link[rel="manifest"]') return manifest ? {} : null;
    if (!elements.has(key)) elements.set(key, makeElement());
    return elements.get(key);
  };
  const storage = new Map([
    ['rumbo.v2', JSON.stringify({setup: true, subjects, avail: Array(7).fill(0), ...state})],
    ['rumbo.v2.tab', 'plan'],
  ]);
  const noop = () => {};
  const context = vm.createContext({
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    },
    localStorage: {getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v)},
    document: {querySelector: selector, querySelectorAll: () => [], body: makeElement(),
      documentElement: makeElement(), addEventListener: noop},
    navigator: {}, addEventListener: noop, setTimeout: noop, clearTimeout: noop,
    setInterval: noop, clearInterval: noop, CSS: {escape: String},
    window: {claude}, claude,
  });
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].pop()[1];
  vm.runInContext(code, context);
  const run = source => vm.runInContext(source, context);
  return {
    run, storage, main: () => selector('#main').innerHTML, advance: hour => { now += hour * 3600000; },
    at: (offset = 0) => run(`planFor(${JSON.stringify(date(offset))})`),
    progress: id => run(`(() => {
      const plan = buildStudyPlan(), id = ${JSON.stringify(id)};
      plan.firstStudy(id);
      return plan.progress.get(id);
    })()`),
    load: data => { context.fixture = raw(data); run('S=hydrate(fixture);render()'); },
  };
}

test('dos exámenes simultáneos y una entrega comparten los días sin superar su tiempo', () => {
  const a = app({events: [event('mates', 120, 3), event('english', 90, 3, {subj: 'ing'}),
    event('entrega', 60, 2, {kind: 'tarea'})], avail: [0, 90, 90, 90, 0, 0, 0]});
  assert.equal(a.run('buildStudyPlan().shortages.length'), 0);
  assert.equal(a.run('buildStudyPlan().needed'), 270);
  assert.equal(a.run('buildStudyPlan().available'), 270);
  for (const id of ['mates', 'english', 'entrega']) assert.equal(a.progress(id).assigned, a.progress(id).n);
  for (const d of [0, 1, 2]) assert.equal(a.at(d).total, 90);
  assert.ok(new Set(academic(a.at(0)).map(b => b.eventId)).size > 1);
});

test('minutos escasos e impares: la preparación cabe exactamente', () => {
  const a = app({events: [event('one', 7, 1), event('two', 11, 1)], exc: {[today]: 17}});
  const P = a.at();
  assert.equal(P.total, 17);
  assert.equal(P.pending, 17);
  assert.equal(a.progress('one').missing + a.progress('two').missing, 1);
  assert.ok(P.blocks.every(b => b.min > 0));
});

test('descansos y excepciones no reciben bloques y se recalcula al cambiarlos', () => {
  const a = app({events: [event('mates', 100, 3)], avail: Array(7).fill(60), exc: {[date(1)]: 0}});
  assert.equal(a.at(1).blocks.length, 0);
  assert.equal(a.progress('mates').missing, 0);
  a.run(`A.excoff({day:'${today}'})`);
  assert.equal(a.at().pending, 0);
  assert.equal(a.at(2).pending, 60);
  assert.equal(a.progress('mates').missing, 40);
  a.run(`A.excdel({day:'${today}'})`);
  assert.equal(a.progress('mates').missing, 0);
});

test('detecta el cuello de botella aunque sobre tiempo después y propone alternativas', () => {
  const a = app({events: [event('temprano <&>', 100, 1), event('tarde', 30, 3, {kind: 'tarea'})],
    exc: {[today]: 25, [date(2)]: 150}});
  assert.equal(a.run('buildStudyPlan().available'), 175);
  assert.equal(a.run('buildStudyPlan().needed'), 130);
  assert.equal(a.progress('temprano <&>').missing, 75);
  assert.equal(a.progress('tarde').missing, 0);
  assert.match(a.main(), /Faltan 1 h 15/);
  assert.match(a.main(), /temprano &lt;&amp;&gt;/);
  assert.match(a.main(), /Ajustar mi tiempo/);
});

test('puede empezar antes de la ventana preferida y admite entregas el mismo día y atrasadas', () => {
  const a = app({events: [event('future', 180, 35), event('today', 15, 0, {kind: 'tarea'}),
    event('late', 10, -1, {kind: 'tarea'}), event('old', 10, -1), event('delivered', 20, 0, {kind: 'tarea', done: true})],
    exc: {[today]: 25, [date(4)]: 180}});
  assert.equal(a.progress('future').first, date(4));
  assert.equal(a.progress('future').missing, 0);
  assert.equal(a.progress('today').assigned, 15);
  assert.equal(a.progress('late').assigned, 10);
  assert.equal(a.progress('old'), undefined);
  assert.equal(a.progress('delivered'), undefined);
  assert.match(a.main(), /Entrega atrasada/);
});

test('el repaso antes del examen se limita al margen y deja de salir tras la hora del examen', () => {
  const a = app({events: [event('one', 30, 0), event('two', 30, 0)], exc: {[today]: 19}});
  assert.equal(a.at().blocks.length, 1);
  assert.equal(a.at().total, 15);
  assert.equal(a.at().blocks[0].optional, true);
  assert.equal(a.progress('one').assigned, 0);
  assert.equal(a.progress('one').missing, 30);
  a.advance(5);
  a.run('render()');
  assert.equal(a.at().blocks.length, 0);
  assert.equal(a.progress('two'), undefined);
});

test('marcar y desmarcar conserva la identidad, el progreso y la XP del bloque', () => {
  const a = app({events: [event('e', 80, 2)], avail: Array(7).fill(40)});
  const b = academic(a.at())[0];
  const tick = () => a.run(`A.tick({d:'${today}',k:'${b.key}'})`);
  tick();
  assert.equal(a.at().blocks.filter(x => x.key === b.key).length, 1);
  assert.equal(a.at().pending, 0);
  assert.equal(a.progress('e').left, 40);
  assert.equal(a.run('xpTot()'), 55);
  tick();
  assert.equal(a.progress('e').left, 80);
  assert.equal(a.at().pending, 40);
  assert.equal(a.run('xpTot()'), 0);
  assert.equal(a.run('Object.keys(S.del).length'), 2);
});

test('no regenera la clave antigua completada ni descuenta dos veces un bloque sincronizado', () => {
  const key = today + '|e|0';
  const a = app({events: [event('e', 100, 1)], exc: {[today]: 100},
    planDone: {[today]: [key]}, planAt: {[key]: 100},
    planSnap: {day: today, blocks: [{key, ev: 'e', subj: 'mat', min: 30}]},
    log: [log('legacy', 30, 0, {eventId: 'e', key})]});
  assert.equal(a.at().blocks.filter(x => x.key === key).length, 1);
  assert.equal(a.at().pending, 70);
  assert.equal(a.progress('e').all, 30);
  a.run(`S.log=S.log.concat([{id:'a',date:'${today}',eventId:'e',subj:'mat',min:20,key:'${today}|e|1',check:1},
    {id:'b',date:'${today}',eventId:'e',subj:'mat',min:25,key:'${today}|e|1',check:1}]);`);
  assert.equal(a.progress('e').all, 55);
  assert.equal(a.at().pending, 45);
  assert.equal(a.run('S.log.length'), 3);
});

test('terminar un temporizador corto y añadir tiempo manual descuentan solo los minutos reales', () => {
  const a = app({events: [event('e', 50, 1)], exc: {[today]: 50}});
  const b = academic(a.at())[0];
  a.run(`S.timer={key:'${b.key}',id:'timer',subj:'mat',eventId:'e',min:50,day:'${today}',task:'Estudiar'};render()`);
  assert.equal(a.at().pending, 0);
  assert.equal(a.at().reserved, 50);
  assert.equal(a.progress('e').assigned, 50);
  a.run('finishTimer(12)');
  assert.equal(a.progress('e').all, 12);
  assert.equal(a.at().pending, 38);
  assert.notEqual(a.at().blocks[0].key, b.key);
  a.run("ADD={subj:'mat',min:24,day:0,ev:'e'};A.addSave()");
  assert.equal(a.progress('e').all, 36);
  assert.equal(a.at().pending, 14);
  assert.equal(a.run('S.planDone[today()].length'), 1);
  assert.equal(a.at().blocks.reduce((sum, x) => sum + x.min, 0), 38);
});

test('el estudio libre de hoy consume tiempo del día aunque no pertenezca a un examen', () => {
  const a = app({events: [event('e', 100, 2)], avail: Array(7).fill(50), log: [log('libre', 30)]});
  assert.equal(a.at().logged, 30);
  assert.equal(a.at().pending, 20);
  assert.equal(a.progress('e').all, 0);
  assert.equal(a.progress('e').missing, 30);
  a.run(`S.log.push({id:'overflow',date:'${today}',subj:'ing',min:40});render()`);
  assert.equal(a.at().logged, 70);
  assert.equal(a.at().pending, 0);
  assert.equal(a.at().total, 50);
});

test('la foto de ayer se usa para avisar y no suma otra vez bloques hechos o repasos', () => {
  const d = date(-1), completed = d + '|e|1', partial = d + '|e|0';
  const a = app({events: [event('e', 70, 2)], avail: Array(7).fill(40),
    planDone: {[d]: [completed]},
    planSnap: {day: d, blocks: [{key: partial, ev: 'e', subj: 'mat', min: 25},
      {key: completed, ev: 'e', subj: 'mat', min: 20}, {key: d + '|e|hoy', ev: 'e', subj: 'mat', min: 15}]},
    log: [log('partial', 10, -1, {eventId: 'e', key: partial}), log('complete', 20, -1, {eventId: 'e', key: completed})]});
  assert.equal(a.progress('e').left, 40);
  assert.equal(a.progress('e').assigned, 40);
  assert.deepEqual(raw(a.run('S.missed')), {day: today, from: d, n: 1, min: 15, subjs: ['mat']});
  a.run('render()');
  assert.equal(a.run('S.missed.min'), 15);
});

test('la estimación aprende con evidencia y conserva las horas introducidas manualmente', () => {
  const next = event('e', null, 5);
  const past = [event('one', null, -20, {grade: 9}), event('two', null, -10, {grade: 8}),
    event('poor', null, -5, {grade: 3})];
  const a = app({events: [next]});
  assert.equal(a.progress('e').n, 180);
  a.load({setup: true, subjects, events: [...past, next], log: [
    log('one', 100, -21, {eventId: 'one'}), log('two', 110, -11, {eventId: 'two'}),
    log('poor', 50, -6, {eventId: 'poor'}), log('after', 240, -4, {eventId: 'poor'}),
  ]});
  assert.ok(a.progress('e').n < 180 && a.progress('e').n > 150);
  a.run("evById('e').hours=1.17");
  assert.equal(a.progress('e').n, 70);
  a.load({setup: true, subjects, events: [next, past[0]], log: [log('slow', 260, -20, {eventId: 'one'})]});
  assert.ok(a.progress('e').n > 180);
  a.load({setup: true, subjects, events: [next, past[2]], log: [log('poor', 50, -6, {eventId: 'poor'})]});
  assert.equal(a.progress('e').n, 180);
});

test('dificultad, temario, notas y objetivos influyen en la carga y la prioridad', () => {
  const goals = subjects.map(s => ({...s, target: s.id === 'mat' ? 9 : null}));
  const a = app({subjects: goals, topics: {mat: [{id: 'known', t: 'Conocido', done: true}, {id: 'new', t: 'Nuevo'}]},
    events: [event('past', null, -10, {grade: 4}), event('weak', 100, 1, {level: 'fuerte'}),
      event('other', 100, 1, {subj: 'ing'}), event('topics', null, 9, {topicIds: ['known', 'new'], level: 'global'})],
    avail: Array(7).fill(60)});
  assert.ok(a.progress('weak').assigned > a.progress('other').assigned);
  assert.ok(a.progress('topics').n > 360);
  const estimate = a.progress('topics').n;
  a.run("S.topics.mat[0].done=false");
  assert.ok(a.progress('topics').n > estimate);
  a.run("evById('topics').level='ligero'");
  assert.ok(a.progress('topics').n < estimate);
});

test('propone recuperación activa y repaso espaciado cuando hay estudio previo', () => {
  const a = app({events: [event('e', 160, 4)], avail: [40, 60, 40, 30, 60, 40, 40],
    log: [log('worked', 50, -3, {eventId: 'e'}), log('eng', 30, -3, {subj: 'ing'})]});
  assert.match(academic(a.at())[0].task, /Repaso espaciado/);
  assert.ok(a.at().blocks.some(b => b.subj === 'ing' && b.optional && /memoria/.test(b.task)));
  assert.ok([...Array(6).keys()].filter(d => academic(a.at(d)).length).length > 1);
});

test('los repasos de mantenimiento siguen intervalos de 1, 3 y 7 días', () => {
  const a = app({avail: Array(7).fill(20), log: [
    log('study', 35, -1), log('review', 15, 0, {key: today + '|r-mat'}),
  ]});
  assert.equal(a.at().pending, 0);
  assert.equal(a.at(1).pending, 0);
  assert.equal(a.at(2).pending, 20);
  assert.equal(a.at(3).pending, 0);
  assert.equal(a.at(6).pending, 20);
});

test('los bloques caben entre descansos y se reserva la pausa de una sesión libre activa', () => {
  const a = app({events: [event('e', 70, 1)], exc: {[today]: 70}, pomo: true, pomoW: 25, pomoR: 5});
  assert.ok(academic(a.at()).every(b => b.min <= 34));
  a.run(`S.timer={day:'${today}',min:40,pomo:true,subj:'ing',task:'Sesión libre'}`);
  assert.equal(a.at().reserved, 40);
  assert.equal(a.at().pending, 25);
  assert.equal(a.progress('e').missing, 45);
});

test('las casillas sincronizadas no duplican horas semanales ni XP y un desmarcado gana a una copia antigua', () => {
  const key = today + '|e|0';
  const a = app({events: [event('e', 100, 1)], avail: Array(7).fill(100),
    planDone: {[today]: [key]}, planAt: {[key]: 100}, log: [
      log('left', 30, 0, {key, eventId: 'e', check: 1, blockXP: 'xp-left', u: 100}),
      log('right', 30, 0, {key, eventId: 'e', check: 1, blockXP: 'xp-right', u: 90}),
    ], xpLog: [{id: 'xp-left', v: 45, d: today}, {id: 'xp-right', v: 45, d: today}]});
  assert.equal(a.at().logged, 30);
  assert.equal(a.run('totMin()'), 30);
  assert.equal(a.run('minsBy(today(),today()).mat'), 30);
  assert.equal(a.run('xpTot()'), 45);
  a.run(`const stale=JSON.parse(JSON.stringify(S));A.tick({d:'${today}',k:'${key}'});
    S=hydrate(mergeStates(S,stale));render()`);
  assert.equal(a.at().logged, 0);
  assert.equal(a.run('xpTot()'), 0);
  a.run(`S=hydrate(mergeStates(S,{...stale,log:[{...stale.log[0],id:"late-copy"}],
    xpLog:[],planAt:{'${key}':90}}));render()`);
  assert.equal(a.progress('e').all, 0);
  assert.equal(a.run('xpTot()'), 0);
});

test('finalizar la misma sesión sincronizada en dos dispositivos suma una sola vez minutos y XP', () => {
  const props = {events: [event('e', 60, 1)], avail: Array(7).fill(60),
    timer: {id: 'same-timer', day: today, subj: 'mat', eventId: 'e', min: 30, key: today + '|e|0'}};
  const a = app(props), b = app(props);
  a.run('finishTimer(20)');
  b.advance(1);
  b.run('finishTimer(25)');
  a.run(`S=hydrate(mergeStates(S,${b.storage.get('rumbo.v2')}));render()`);
  assert.equal(a.run('S.log.length'), 1);
  assert.equal(a.progress('e').all, 25);
  assert.equal(a.run('xpTot()'), 40);
  assert.equal(a.run('S.timer'), null);
});

test('si otro dispositivo marcó la casilla durante un temporizador, se conserva el tiempo real', () => {
  const key = today + '|e|0';
  const a = app({events: [event('e', 45, 1)], avail: Array(7).fill(60),
    planDone: {[today]: [key]}, planAt: {[key]: 100},
    log: [log('left', 45, 0, {key, eventId: 'e', check: 1, blockXP: 'manual-xp'})],
    xpLog: [{id: 'manual-xp', v: 60, d: today}],
    timer: {id: 'in-progress', day: today, subj: 'mat', eventId: 'e', min: 45, key}});
  a.run('finishTimer(35)');
  assert.equal(a.progress('e').all, 35);
  assert.equal(a.at().pending, 10);
  assert.equal(a.run('xpTot()'), 50);
});

test('desmarcar una casilla antigua ambigua conserva el estudio y los XP ya guardados', () => {
  const key = today + '|e|0';
  const a = app({events: [event('e', 60, 1)], avail: Array(7).fill(60), planDone: {[today]: [key]},
    log: [log('legacy', 20, 0, {key, eventId: 'e'})],
    xpLog: [{id: 'a', v: 35, d: today}, {id: 'b', v: 35, d: today}]});
  a.run(`A.tick({d:'${today}',k:'${key}'})`);
  assert.equal(a.progress('e').all, 20);
  assert.equal(a.run('xpTot()'), 70);
  assert.equal(a.at().blocks.some(b => b.key === key), false);
});

test('el repaso breve prioriza dificultad cuando el riesgo académico es el mismo', () => {
  const a = app({events: [event('a-light', 30, 0, {level: 'ligero'}),
    event('z-hard', 30, 0, {level: 'global'})], exc: {[today]: 15}});
  assert.equal(a.at().blocks.length, 1);
  assert.equal(a.at().blocks[0].eventId, 'z-hard');
});

test('un plazo lejano conserva la capacidad exacta y puede usar una excepción anterior a su ventana', () => {
  const deadline = '9999-12-31', early = '2099-02-03';
  const a = app({events: [event('e', 75, 1, {date: deadline})], exc: {[early]: 90, '9999-12-30': 15}});
  assert.equal(a.run('buildStudyPlan().available'), 105);
  assert.equal(a.progress('e').first, early);
  const result = a.run(`(() => {
    const plan=buildStudyPlan();
    const late=planFor('9999-12-30',plan), early=planFor('2099-02-03',plan);
    return [late.pending, early.pending];
  })()`);
  assert.deepEqual(raw(result), [15, 60]);
  a.run('S.avail=[0,40,0,0,0,0,0]');
  assert.ok(a.run('buildStudyPlan().available') > 10000000);
  assert.match(a.progress('e').first, /^9999-12-/);
});

test('la capacidad semanal y las excepciones conservan su día al cruzar el cambio de hora', () => {
  const a = app({avail: [0, 60, 15, 30, 45, 90, 75],
    exc: {'2027-03-27': 0, '2027-03-28': 40}});
  const result = a.run(`(() => {
    const day='2027-03-25',capacity=studyCapacity(day,20);
    const days=Array.from({length:14},(_,i)=>addDays(day,i));
    return [days.map((_,i)=>capacity(i)-capacity(i-1)),days.map((date,i)=>i?availOn(date):20)];
  })()`);
  assert.deepEqual(raw(result[0]), raw(result[1]));
});

test('240 calendarios variados respetan cada corte y alcanzan la capacidad factible', () => {
  let seed = 8128;
  const rand = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
  const a = app();
  for (let round = 0; round < 240; round++) {
    const length = 7 + rand(8), available = Array.from({length: 7}, () => rand(75));
    const exc = {}, capacity = Array.from({length}, (_, i) => {
      const day = date(i);
      if (rand(3) === 0) exc[day] = rand(75);
      return exc[day] ?? available[new Date(day + 'T12:00:00Z').getUTCDay()];
    });
    const jobs = Array.from({length: 1 + rand(8)}, (_, i) => ({id: 'e' + i, min: 1 + rand(160),
      cut: rand(length), kind: rand(3) === 0 ? 'tarea' : 'examen'}));
    a.load({setup: true, subjects, avail: available, exc,
      events: jobs.map(j => event(j.id, j.min, j.cut + (j.kind === 'examen' ? 1 : 0), {kind: j.kind}))});
    const allocated = new Map();
    let demand = 0, free = 0, minLoss = 0;
    for (const [d, cap] of capacity.entries()) {
      const P = a.at(d);
      assert.ok(P.total <= cap, 'capacidad del día en el calendario ' + round);
      free += cap;
      demand += jobs.filter(j => j.cut === d).reduce((m, j) => m + j.min, 0);
      minLoss = Math.max(minLoss, demand - free);
      for (const b of academic(P)) {
        assert.ok(jobs.find(j => j.id === b.eventId).cut >= d);
        allocated.set(b.eventId, (allocated.get(b.eventId) || 0) + b.min);
      }
    }
    assert.equal(demand - [...allocated.values()].reduce((m, x) => m + x, 0), minLoss);
    for (const j of jobs) assert.equal((allocated.get(j.id) || 0) + a.progress(j.id).missing, j.min);
  }
});

test('la versión Artifact conserva los datos antiguos y usa las capacidades y la ruta actuales', async () => {
  assert.doesNotMatch(artifact, /<!doctype|<link rel="manifest"|serviceWorker\.register/);
  assert.match(artifact, /^<title>Rumbo<\/title>/);
  const calls = [], writes = [];
  let callback;
  const client = {db: {doc: p => {
    calls.push(p);
    return {onSnapshot: cb => { callback = cb; }, set: data => { writes.push(data); return Promise.resolve(); }};
  }}, user: {id: async () => 'prueba'}, assets: {}};
  const a = app({updatedAt: 1}, {html: artifact, manifest: false, claude: {use: async name => {
    calls.push(name);return client[name];
  }}});
  await new Promise(setImmediate);
  a.run('push()');
  assert.equal(writes.length, 0);
  const remote = {updatedAt: 3, subjects, events: [event('cloud', 45, 1)],
    notes: {mat: 'Nota anterior'}, files: [{id: 'archivo'}], xp: 42, avail: Array(7).fill(45)};
  callback({metadata: {hasPendingWrites: false}, exists: true,
    data: () => ({updatedAt: 3, json: JSON.stringify(remote)})});
  a.run('push()');
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['db', 'user', 'assets', 'data/users/prueba/state']);
  assert.deepEqual([...a.storage.keys()].sort(), ['rumbo.v2', 'rumbo.v2.tab']);
  const stored = JSON.parse(a.storage.get('rumbo.v2'));
  assert.equal(stored.setup, true);
  assert.equal(stored.notes.mat, remote.notes.mat);
  assert.deepEqual(stored.files, remote.files);
  assert.equal(stored.xp, 42);
  assert.equal(a.progress('cloud').assigned, 45);
  assert.ok(writes.length > 0);
  assert.equal(JSON.parse(writes.at(-1).json).notes.mat, remote.notes.mat);
});

test('un documento antiguo sin sello de tiempo recupera los datos y un reset remoto no resucita un timer', async () => {
  let deliver;
  const a = app({setup: false}, {html: artifact, manifest: false, claude: {use: async name => ({
    db: {doc: () => ({onSnapshot: listener => { deliver = listener; }, set: async () => {}})},
    user: {id: async () => 'legacy'}, assets: {},
  })[name]}});
  await new Promise(setImmediate);
  const sync = state => deliver({metadata: {hasPendingWrites: false}, exists: true,
    data: () => ({updatedAt: state.updatedAt, json: JSON.stringify(state)})});
  sync({name: 'Datos antiguos', xp: 42, subjects, events: [event('e', 75, 2)]});
  assert.equal(a.run('S.setup'), true);
  assert.equal(a.run('S.name'), 'Datos antiguos');
  assert.equal(a.run('xpTot()'), 42);
  a.run(`S.timer={id:'old',day:today(),min:30,subj:'mat'}`);
  sync({setup: false, resetAt: 42, updatedAt: 43});
  assert.equal(a.run('S.timer'), null);
  assert.equal(a.run('S.events.length'), 0);
});

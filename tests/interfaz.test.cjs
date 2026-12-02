const assert = require('node:assert/strict');
const {after, before, test} = require('node:test');
const {chromium, devices} = require(process.env.RUMBO_PLAYWRIGHT || 'playwright-core');
const preview = require('../scripts/preview.cjs');

const date = '2026-11-30';
const next = '2026-12-01';
const subjects = [
  {id: 'mat', name: 'Matemáticas II', color: '#6699ff', target: null},
  {id: 'ing', name: 'Inglés II', color: '#66aaff', target: null},
];
const event = (id, title, hours, day = next, extra = {}) =>
  ({id, title, hours, date: day, kind: 'examen', subj: 'mat', grade: null, temas: 2, level: 'normal', ...extra});
const fixture = {setup: true, name: 'Manuel de prueba', subjects,
  avail: [0, 60, 60, 60, 0, 0, 0], intro: {tour: 1, steps: 1}};

let server, origin, browser;
before(async () => {
  ({server, origin} = await preview());
  browser = await chromium.launch(process.env.RUMBO_BROWSER_CHANNEL ? {channel: process.env.RUMBO_BROWSER_CHANNEL} : {});
});
after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

function action(scope, act) {
  return scope.locator(`[data-act="${act}"]`);
}
async function tab(page, name) {
  await page.locator('.tb').and(page.getByRole('button', {name, exact: true})).click();
}
function stored(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('rumbo.v2')));
}
async function screens(t, callback, {state = fixture, mobile = false, artifact = false, cloud, worker = false} = {}) {
  const context = await browser.newContext({
    ...(mobile ? devices['iPhone 13 Mini'] : {viewport: {width: 1366, height: 768}}),
    ...(mobile ? {viewport: {width: 375, height: 812}} : {}),
    serviceWorkers: worker ? 'allow' : 'block', reducedMotion: 'reduce', timezoneId: 'Europe/Madrid',
  });
  context.setDefaultTimeout(7000);
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.fulfill({body: ''}));
  await page.clock.install({time: new Date(date + 'T09:00:00Z')});
  await page.addInitScript(({state, cloud}) => {
    if (state && !localStorage.getItem('rumbo.v2')) {
      localStorage.setItem('rumbo.v2', JSON.stringify(state));
      localStorage.setItem('rumbo.v2.tab', 'plan');
    }
    if (cloud) {
      window.rumboCloud = {requests: [], writes: []};
      window.claude = {use: async name => {
        window.rumboCloud.requests.push(name);
        if (name === 'user') return {id: async () => 'fixture'};
        if (name === 'assets') return {};
        return {doc: path => {
          window.rumboCloud.requests.push(path);
          return {
            onSnapshot: next => {
              window.rumboCloud.receive = payload => next({
                exists: true, metadata: {hasPendingWrites: false},
                data: () => ({json: JSON.stringify(payload), updatedAt: payload.updatedAt}),
              });
              window.rumboCloud.receive(cloud);
            },
            set: async body => window.rumboCloud.writes.push(JSON.parse(body.json)),
          };
        }};
      }};
    }
  }, {state, cloud});
  await page.goto(origin + (artifact ? '/artifact/' : '/rumbo/'));
  await callback(page, context);
  assert.deepEqual(errors, []);
}

test('móvil: prioridades, plazos inviables, excepción y revisión del calendario', t => screens(t, async page => {
  const main = page.locator('#main');
  const warning = main.locator('.warnbox');
  assert.match(await warning.innerText(), /Control urgente.*faltan 40 min/);
  assert.match(await main.locator('.freebar').innerText(), /1 h por hacer/);
  assert.equal(await warning.getByText(/Entrega.*faltan/).count(), 0);
  await main.getByRole('button', {name: 'Este día no puedo estudiar'}).click();
  assert.match(await warning.innerText(), /Control urgente.*faltan 1 h 40/);
  assert.match(await main.locator('.freebar').innerText(), /0 min por hacer/);
  assert.equal(await main.getByRole('button', {name: 'Empezar', exact: true}).count(), 0);
  await main.getByRole('button', {name: /Volver a lo normal/}).click();
  assert.match(await warning.innerText(), /Control urgente.*faltan 40 min/);
  await main.locator(`[data-act="psel"][data-d="${next}"]`).click();
  assert.match(await main.getByText('Mañana', {exact: true}).last().innerText(), /Mañana/);
  assert.equal(await main.getByRole('button', {name: 'Marcar como hecho'}).count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
}, {mobile: true, state: {...fixture, events: [
  event('urgent', 'Control urgente', 100 / 60),
  event('later', 'Entrega', 1, '2026-12-02', {kind: 'tarea', subj: 'ing'}),
]}}));

test('un bloque mantiene su casilla tras recargar, undo y temporizador registran los minutos reales', t => screens(t, async page => {
  const main = page.locator('#main');
  const check = main.getByRole('button', {name: 'Marcar como hecho', exact: true});
  const undo = main.getByRole('button', {name: 'Desmarcar bloque', exact: true});
  await check.click();
  const key = await undo.getAttribute('data-k');
  await page.reload();
  assert.equal(await undo.getAttribute('data-k'), key);
  assert.equal((await stored(page)).log.length, 1);
  await undo.click();
  assert.equal((await stored(page)).log.length, 0);
  await main.getByRole('button', {name: 'Empezar', exact: true}).click();
  await page.getByRole('button', {name: 'Pausa'}).click();
  await page.getByRole('button', {name: 'Seguir', exact: true}).click();
  await page.clock.fastForward(12 * 60_000);
  await page.getByRole('button', {name: 'Terminar', exact: true}).click();
  assert.deepEqual((await stored(page)).log.map(l => l.min), [12]);
  assert.match(await main.locator('.freebar').innerText(), /38 min por hacer · 12 min registrados/);
  await tab(page, 'Estudio');
  await page.getByText('Añadir tiempo ya estudiado', {exact: true}).click();
  const slider = page.getByRole('slider', {name: 'Minutos estudiados'});
  await slider.fill('30');
  await action(page.locator('#sh'), 'addSave').click();
  await tab(page, 'Plan');
  assert.deepEqual((await stored(page)).log.map(l => l.min), [12, 30]);
  assert.match(await main.locator('.freebar').innerText(), /8 min por hacer · 42 min registrados/);
  assert.equal(await undo.count(), 1);
  await undo.click();
  assert.deepEqual((await stored(page)).log.map(l => l.min), [12, 30]);
}, {state: {...fixture, exc: {[date]: 50}, events: [event('e', 'Álgebra', 50 / 60)]}}));

test('editar datos antiguos conserva la precisión de horas, peso y nota', t => screens(t, async page => {
  const sheet = page.locator('#sh');
  await page.getByText('Examen · Trigonometría', {exact: true}).click();
  assert.equal(await sheet.locator('#evh').inputValue(), '1,17');
  assert.equal(await sheet.locator('#evw').inputValue(), '33,5');
  assert.match(await sheet.locator('#estbox').innerText(), /1 h 10/);
  await sheet.locator('#evh').fill('1,1 h');
  await action(sheet, 'saveev').click();
  await page.getByText('Pon un número de horas mayor que cero o deja el campo vacío').waitFor();
  await sheet.locator('#evh').fill('1,17');
  await sheet.locator('#evt').fill('Trigonometría II');
  await action(sheet, 'saveev').click();
  assert.equal((await stored(page)).events.find(e => e.id === 'new').hours, 1.17);
  assert.equal((await stored(page)).events.find(e => e.id === 'new').w, 33.5);
  await tab(page, 'Estudio');
  await page.locator('[data-act="subj"][data-id="mat"]').first().click();
  await sheet.getByText('Control anterior', {exact: true}).click();
  assert.equal(await sheet.locator('#evg').inputValue(), '8,45');
  await action(sheet, 'saveev').click();
  assert.equal((await stored(page)).events.find(e => e.id === 'old').grade, 8.45);
}, {state: {...fixture, setup: undefined, events: [
  event('new', 'Trigonometría', 1.17, next, {w: 33.5}),
  event('old', 'Control anterior', null, '2026-11-12', {grade: 8.45}),
]}}));

test('alta, entrega, nota, horario, tema y calculadora PAU conservan sus entradas normales', t => screens(t, async page => {
  const main = page.locator('#main'), sheet = page.locator('#sh');
  await action(main, 'newev').first().click();
  await sheet.locator('#evt').fill('Prueba de funciones');
  await sheet.locator('#evd').fill(next);
  await sheet.locator('#evh').fill('0,5');
  await action(sheet, 'saveev').click();
  assert.match(await main.innerText(), /Prueba de funciones/);
  await action(page, 'quick').click();
  await sheet.getByRole('button', {name: /Nueva tarea/}).click();
  await sheet.locator('#evt').fill('Comentario para entregar');
  await sheet.locator('#evd').fill(date);
  await sheet.locator('#evh').fill('0,25');
  await action(sheet, 'saveev').click();
  await main.getByText('Tarea · Comentario para entregar', {exact: true}).click();
  await action(sheet, 'evdone').click();
  assert.equal((await stored(page)).events.find(e => e.kind === 'tarea').done, true);
  await action(page, 'quick').click();
  await sheet.getByRole('button', {name: /Poner una nota/}).click();
  await sheet.locator('#evt').fill('Prueba corregida');
  await sheet.locator('#gv').fill('8,45');
  await action(sheet, 'savegrade').click();
  assert.equal((await stored(page)).events.find(e => e.title === 'Prueba corregida').grade, 8.45);
  await page.getByRole('button', {name: 'Horario de clase', exact: true}).click();
  await sheet.getByText('Horario', {exact: true}).waitFor();
  await action(sheet, 'close').click();
  await tab(page, 'Perfil');
  await main.locator('[data-act="subj"][data-id="mat"]').click();
  await sheet.locator('#tpin').fill('Límites laterales');
  await sheet.getByRole('button', {name: 'Añadir tema', exact: true}).click();
  await sheet.getByRole('button', {name: 'Dominado', exact: true}).click();
  assert.equal((await stored(page)).topics.mat[0].done, true);
  await action(sheet, 'close').click();
  await main.getByRole('button', {name: 'Ajustes', exact: true}).click();
  await sheet.locator('[data-act="theme"][data-k="pastel"]').click();
  assert.equal((await stored(page)).theme, 'pastel');
  await action(sheet, 'close').first().click();
  await page.getByTitle('Días para la PAU').click();
  await sheet.getByText('Calculadora PAU', {exact: true}).waitFor();
  assert.match(await sheet.locator('#pauRes').innerText(), /Nota de admisión/);
}, {state: {...fixture, events: []}}));

test('el cuestionario sin datos llega a un plan inicial en escritorio', t => screens(t, async page => {
  await page.locator('#onbName').fill('Nombre de prueba');
  await page.getByRole('button', {name: 'Empezar', exact: true}).click();
  await page.getByRole('button', {name: '2º de ESO', exact: true}).click();
  for (let i = 0; i < 3; i++) await page.getByRole('button', {name: 'Siguiente', exact: true}).click();
  await page.getByRole('button', {name: 'Listo, empezar', exact: true}).click();
  await tab(page, 'Plan');
  await page.getByText('Aún no tienes exámenes', {exact: true}).waitFor();
  const state = await stored(page);
  assert.equal(state.setup, true);
  assert.equal(state.etapa, 'eso');
  assert.equal(state.name, 'Nombre de prueba');
}, {state: null}));

test('el examen de hoy retira el repaso cuando termina el horario y permite registrar la nota', t => screens(t, async page => {
  const main = page.locator('#main'), sheet = page.locator('#sh');
  await main.getByText(/Repaso antes del examen/).waitFor();
  await page.clock.fastForward(5 * 60 * 60_000);
  await sheet.getByText('¿Qué has sacado?', {exact: true}).waitFor();
  assert.equal(await main.getByText(/Repaso antes del examen/).count(), 0);
  await sheet.locator('#gv').fill('7,25');
  await action(sheet, 'savegrade').click();
  assert.equal((await stored(page)).events[0].grade, 7.25);
}, {state: {...fixture, events: [event('e', 'Examen de hoy', 1, date)]}}));

test('el código de traspaso recupera historial y ajustes en un navegador nuevo', async t => {
  let code;
  await screens(t, async page => {
    const sheet = page.locator('#sh');
    await tab(page, 'Perfil');
    await page.getByRole('button', {name: 'Ajustes', exact: true}).click();
    await action(sheet, 'xfer').click();
    await action(sheet, 'xcopy').click();
    await page.waitForFunction(() => document.querySelector('#xout').value.startsWith('RUMBO'));
    code = await sheet.locator('#xout').inputValue();
  }, {state: {...fixture, theme: 'minimal', xp: 42, notes: {mat: 'Fórmulas guardadas'},
    log: [{id: 'old-record', date, subj: 'mat', min: 20}],
    events: [event('old-event', 'Examen conservado', 0.5)]}});
  await screens(t, async page => {
    const sheet = page.locator('#sh');
    await action(page.locator('#main'), 'xfer').click();
    await sheet.locator('#xin').fill(code);
    await action(sheet, 'xload').click();
    await tab(page, 'Plan');
    await page.getByText('Examen · Examen conservado', {exact: true}).waitFor();
    const state = await stored(page);
    assert.equal(state.theme, 'minimal');
    assert.equal(state.xp, 42);
    assert.equal(state.notes.mat, 'Fórmulas guardadas');
    assert.deepEqual(state.log.map(row => row.min), [20]);
  }, {state: null});
});

test('Pages en subruta: manifest e iconos válidos, service worker y recarga offline conservan el plan', t => screens(t, async (page, context) => {
  await page.evaluate(async () => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), origin + '/rumbo/');
  const manifest = await (await context.request.get(origin + '/rumbo/manifest.webmanifest')).json();
  assert.equal(manifest.scope, './');
  assert.equal(manifest.start_url, './');
  for (const icon of [...manifest.icons.map(icon => icon.src), 'icon-180.png']) {
    assert.equal((await context.request.get(origin + '/rumbo/' + icon)).headers()['content-type'], 'image/png');
  }
  await page.getByText('Examen · Control sin red', {exact: true}).waitFor();
  assert.equal(await page.evaluate(async () => (await fetch('inexistente')).status), 404);
  assert.equal(await page.evaluate(async () => !!await caches.match(new URL('inexistente', location.href))), false);
  await context.setOffline(true);
  await page.goto(origin + '/rumbo/?offline=1');
  await page.getByText('Examen · Control sin red', {exact: true}).waitFor();
  assert.equal(await page.evaluate(async () => fetch('inexistente').then(() => true, () => false)), false);
}, {worker: true, state: {...fixture, events: [event('off', 'Control sin red', 0.5)]}}));

test('sin cuenta, una copia incompatible no modifica el plan ni descarga el SDK de Firebase', t => screens(t, async page => {
  const before = await stored(page);
  await tab(page, 'Perfil');
  await page.getByRole('button', {name: 'Ajustes', exact: true}).click();
  const sheet = page.locator('#sh');
  await action(sheet, 'xfer').click();
  const invalid = 'RUMBO0:' + Buffer.from(JSON.stringify({name: 'Copia incompatible', events: {}})).toString('base64');
  await sheet.locator('#xin').fill(invalid);
  await action(sheet, 'xload').click();
  await page.getByText('Ese código no es válido.', {exact: false}).waitFor();
  assert.deepEqual(await stored(page), before);
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(entry => entry.name.includes('gstatic.com/firebasejs/'))), false);
}, {state: {...fixture, events: [event('saved', 'Examen que sigue guardado', 0.5)]}}));

test('Artifact: el fragmento usa db, user y assets, conserva datos previos y guarda una edición', t => screens(t, async page => {
  await tab(page, 'Plan');
  await page.getByText('Examen · Examen importado desde Claude', {exact: true}).click();
  const sheet = page.locator('#sh');
  await sheet.locator('#evt').fill('Examen editado en Claude');
  await action(sheet, 'saveev').click();
  await page.waitForFunction(() => window.rumboCloud.writes.some(state =>
    state.events.some(e => e.title === 'Examen editado en Claude')));
  assert.deepEqual(await page.evaluate(() => window.rumboCloud.requests), ['db', 'user', 'assets', 'data/users/fixture/state']);
  assert.equal(await page.locator('link[rel="manifest"]').count(), 0);
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0);
  const state = await stored(page);
  assert.equal(state.setup, true);
  assert.equal(state.notes.mat, 'Apuntes sin migrar');
  assert.equal(state.xp, 42);
}, {artifact: true, state: null, cloud: {...fixture, setup: undefined, updatedAt: 1, xp: 42,
  notes: {mat: 'Apuntes sin migrar'}, events: [event('e', 'Examen importado desde Claude', 0.5)]}}));

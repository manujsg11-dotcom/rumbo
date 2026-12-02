const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {after, before, test} = require('node:test');
const {chromium, webkit, devices} = require(process.env.RUMBO_PLAYWRIGHT || 'playwright-core');
const preview = require('../scripts/preview.cjs');

const enabled = process.env.RUMBO_EMULATOR === '1';
const projectId = 'demo-rumbo-audit';
const authOrigin = 'http://127.0.0.1:9099';
const firestoreOrigin = 'http://127.0.0.1:8080';
const apiKey = 'demo-rumbo-key';
const password = 'Rumbo-ficticio-2026!';
const sdk = 'https://www.gstatic.com/firebasejs/13.3.0/';
const originPrefix = '/rumbo/';
const date = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Madrid'}).format(new Date());
const tomorrow = new Date(Date.parse(date + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
const event = {id: 'control', title: 'Control de auditoría', date: tomorrow, kind: 'examen',
  subj: 'mat', hours: 2, grade: null, level: 'normal', temas: 1};
const guest = {
  setup: true, name: 'Perfil local de auditoría', updatedAt: 1, theme: 'minimal',
  events: [event], subjects: [{id: 'mat', name: 'Matemáticas II', color: '#6699ff'}],
  notes: {mat: 'Apunte inicial'}, sched: {1: ['mat', '', '', '', '', '']}, xp: 42,
  log: [{id: 'sesion-clasica', date, subj: 'mat', min: 20}], topics: {mat: [{id: 'tema', t: 'Álgebra'}]},
  intro: {tour: 1, steps: 1}, files: [{id: 'archivo', name: 'Ejemplo PDF', date, url: 'https://example.test/ejemplo.pdf'}],
};

let server, origin, browser, mobileBrowser;
before(async () => {
  if (!enabled) return;
  assert.ok((await fetch(authOrigin)).ok);
  ({server, origin} = await preview());
  browser = await chromium.launch(process.env.RUMBO_BROWSER_CHANNEL ? {channel: process.env.RUMBO_BROWSER_CHANNEL} : {});
  mobileBrowser = process.env.RUMBO_WEBKIT === '1' ? await webkit.launch() : browser;
});
after(async () => {
  if (mobileBrowser !== browser) await mobileBrowser?.close();
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

const auditTest = (name, fn) => test(name, {skip: !enabled, timeout: 90000}, fn);
const email = () => 'rumbo-' + randomUUID() + '@example.test';
const action = (page, name) => page.locator(`[data-act="${name}"]`);
const sheet = page => page.locator('#sh');
const fromBrowser = page => page.evaluate(() => JSON.parse(JSON.stringify(S)));
const local = page => page.evaluate(() => JSON.parse(localStorage.getItem('rumbo.v2')));
const ready = page => page.waitForFunction(() => document.querySelector('#webSyncStatus')?.textContent ===
  'Tus datos están sincronizados.');

async function newBrowser(t, {phone = false, seed = null} = {}) {
  const context = await (phone ? mobileBrowser : browser).newContext({
    ...(phone ? devices['iPhone 13 Mini'] : {viewport: {width: 1366, height: 768}}),
    serviceWorkers: 'block', reducedMotion: 'reduce', timezoneId: 'Europe/Madrid',
  });
  t.after(() => context.close());
  context.setDefaultTimeout(15000);
  await context.route(new RegExp(origin + originPrefix + 'firebase-config.mjs'), route => route.fulfill({
    contentType: 'text/javascript', body: 'export default ' + JSON.stringify({
      projectId, apiKey, appId: '1:123:web:rumbo-emulator', authDomain: projectId + '.firebaseapp.com',
    }),
  }));
  await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.fulfill({body: ''}));
  // Use Firebase's real SDK, with adapters to the two loopback emulators.
  await context.route(sdk + 'firebase-auth.js', route => route.fulfill({
    contentType: 'text/javascript', headers: {'Access-Control-Allow-Origin': '*'},
    body: `
      import {getAuth as actual, connectAuthEmulator} from '${sdk}firebase-auth.js?rumbo=official';
      export * from '${sdk}firebase-auth.js?rumbo=official';
      export function getAuth(app) {
        const auth = actual(app);
        connectAuthEmulator(auth, '${authOrigin}', {disableWarnings: true});
        return auth;
      }
    `,
  }));
  await context.route(sdk + 'firebase-firestore.js', route => route.fulfill({
    contentType: 'text/javascript', headers: {'Access-Control-Allow-Origin': '*'},
    body: `
      import {getFirestore as actual, initializeFirestore as initialize, connectFirestoreEmulator} from '${sdk}firebase-firestore.js?rumbo=official';
      export * from '${sdk}firebase-firestore.js?rumbo=official';
      export function getFirestore(app) {
        const db = actual(app);
        connectFirestoreEmulator(db, '127.0.0.1', 8080);
        return db;
      }
      export function initializeFirestore(app, settings) {
        const db = initialize(app, settings);
        connectFirestoreEmulator(db, '127.0.0.1', 8080);
        return db;
      }
    `,
  }));
  await context.addInitScript(({phone, seed, origin}) => {
    if (location.origin !== origin || window !== top) return;
    if (phone) Object.defineProperty(navigator, 'standalone', {value: true});
    if (seed && !localStorage.getItem('rumbo.v2')) localStorage.setItem('rumbo.v2', JSON.stringify(seed));
  }, {phone, seed, origin});
  const errors = [], warnings = [];
  context.on('page', page => {
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'warning' && /firestore/i.test(message.text())) warnings.push(message.text());
    });
  });
  async function open() {
    const page = await context.newPage();
    await page.goto(origin + originPrefix);
    return page;
  }
  return {context, open, errors, warnings};
}

async function openAccount(page) {
  if (await page.locator('body').evaluate(body => !body.classList.contains('onbm'))) {
    await page.locator('.tb[data-t="perfil"]').click();
    await page.getByRole('button', {name: 'Ajustes', exact: true}).click();
  }
  await action(page, 'webSync').filter({visible: true}).first().click();
}

async function signIn(page, address, register = false, credential = password) {
  await openAccount(page);
  if (register) await page.getByRole('button', {name: 'Crear una cuenta', exact: true}).click();
  await page.locator('#webSyncEmail').fill(address);
  await page.locator('#webSyncPassword').fill(credential);
  await sheet(page).getByRole('button', {name: register ? 'Crear cuenta' : 'Iniciar sesión', exact: true}).click();
  await page.locator('#webSyncStatus').waitFor();
}

async function closeSheet(page) {
  await sheet(page).getByRole('button', {name: 'Cerrar', exact: true}).click();
}

async function openNotes(page) {
  await page.locator('.tb[data-t="perfil"]').click();
  await page.locator('[data-act="subj"][data-id="mat"]').click();
  await page.locator('#notes').waitFor();
}

async function waitState(page, expression, value) {
  await page.waitForFunction(({expression, value}) => {
    const data = JSON.parse(JSON.stringify(S));
    return expression.split('.').reduce((value, key) => value?.[key], data) === value;
  }, {expression, value});
}

auditTest('SDK real en emuladores: alta, migración íntegra, PC y iPhone, sesiones y retorno al perfil local', async t => {
  const desktop = await newBrowser(t, {seed: guest});
  const mobile = await newBrowser(t, {phone: true});
  const pc = await desktop.open(), phone = await mobile.open();
  const savedGuest = await local(pc);
  const address = email();
  await signIn(pc, address, true);
  await ready(pc);
  assert.deepEqual(await local(pc), savedGuest);
  assert.deepEqual((await fromBrowser(pc)).events, []);
  await action(pc, 'webSyncImport').click();
  await ready(pc);
  assert.equal(await action(pc, 'webSyncImport').count(), 0);
  await signIn(phone, address);
  await ready(phone);
  const phoneData = await fromBrowser(phone);
  for (const key of ['events', 'notes', 'sched', 'topics', 'log', 'files', 'xp', 'theme', 'name']) {
    assert.deepEqual(phoneData[key], guest[key], key);
  }
  await closeSheet(phone);
  await openNotes(phone);
  await phone.locator('#notes').fill('Edición del iPhone');
  await waitState(pc, 'notes.mat', 'Edición del iPhone');

  await action(pc, 'webSyncLogout').click();
  await pc.locator('#webSyncForm').waitFor();
  assert.deepEqual(await local(pc), savedGuest);
  assert.equal((await fromBrowser(pc)).notes.mat, 'Apunte inicial');
  await closeSheet(pc);
  await signIn(pc, email(), true);
  await ready(pc);
  assert.deepEqual((await fromBrowser(pc)).events, []);
  assert.equal((await fromBrowser(phone)).notes.mat, 'Edición del iPhone');
  await action(pc, 'webSyncLogout').click();
  await pc.locator('#webSyncForm').waitFor();
  await closeSheet(pc);
  await signIn(pc, address);
  await ready(pc);
  assert.equal((await fromBrowser(pc)).notes.mat, 'Edición del iPhone');
  assert.deepEqual(desktop.errors, []);
  assert.deepEqual(mobile.errors, []);
});

auditTest('SDK real en emuladores: coexistencia de pestañas, edición en curso y cierre offline', async t => {
  const desktop = await newBrowser(t, {seed: guest});
  const mobile = await newBrowser(t, {phone: true});
  const pc = await desktop.open(), phone = await mobile.open(), address = email();
  await signIn(pc, address, true);
  await ready(pc);
  await action(pc, 'webSyncImport').click();
  await ready(pc);
  await signIn(phone, address);
  await ready(phone);
  await closeSheet(phone);
  await closeSheet(pc);
  const otherTab = await desktop.open();
  await waitState(otherTab, 'events.0.title', event.title);
  await otherTab.locator('.tb[data-t="plan"]').click();
  await otherTab.getByText('Examen · ' + event.title, {exact: true}).click();
  await otherTab.locator('#evt').fill('Título de la segunda pestaña');
  await phone.locator('.tb[data-t="plan"]').click();
  await phone.getByText('Examen · ' + event.title, {exact: true}).click();
  await phone.locator('#evh').fill('1,5');
  await action(phone, 'saveev').click();
  await otherTab.waitForFunction(() => profile.state.events[0].hours === 1.5 && !!heldBase);
  assert.equal(await otherTab.locator('#evt').inputValue(), 'Título de la segunda pestaña');

  await desktop.context.setOffline(true);
  await openNotes(pc);
  await pc.locator('#notes').fill('Texto inmediato antes de cerrar');
  await pc.close();
  await action(otherTab, 'saveev').click();
  await otherTab.waitForFunction(() => {
    const saved = readLocal(draftKey(localAccount));
    return saved?.pending && saved.state.events[0].title === 'Título de la segunda pestaña' &&
      saved.state.events[0].hours === 1.5;
  });
  await openAccount(otherTab);
  await otherTab.getByText(/Sin conexión a Firebase/).waitFor();
  await otherTab.close();
  await desktop.context.setOffline(false);
  const returned = await desktop.open();
  try {
    await waitState(phone, 'notes.mat', 'Texto inmediato antes de cerrar');
    await waitState(phone, 'events.0.title', 'Título de la segunda pestaña');
  } catch (error) {
    const pending = await returned.evaluate(() => Object.keys(localStorage).filter(key => key.includes('.draft.'))
      .map(key => {
        const draft = JSON.parse(localStorage.getItem(key));
        return {revision: draft.revision, note: draft.state.notes.mat, title: draft.state.events[0]?.title};
      }));
    const debug = page => page.evaluate(() => ({revision: profile?.revision, title: S.events[0]?.title, notes: S.notes,
      sheet: sheetOpen(), held: !!heldBase, visible: document.visibilityState}));
    throw new Error(JSON.stringify({pending, pc: await debug(returned), phone: await debug(phone),
      pcWarnings: desktop.warnings, phoneWarnings: mobile.warnings}), {cause: error});
  }
  assert.equal((await fromBrowser(phone)).events[0].hours, 1.5);
  await openAccount(returned);
  await ready(returned);
  assert.deepEqual(desktop.errors, []);
  assert.deepEqual(mobile.errors, []);
});

async function authAccount() {
  const response = await fetch(authOrigin + '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + apiKey, {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({email: email(), password, returnSecureToken: true}),
  });
  assert.equal(response.status, 200);
  return response.json();
}

auditTest('recuperación: se cambia la contraseña con el enlace y se conserva la misma cuenta', async t => {
  const {open} = await newBrowser(t);
  const page = await open(), address = email();
  await signIn(page, address, true);
  await ready(page);
  const uid = await page.evaluate(() => localAccount.uid);
  await action(page, 'webSyncLogout').click();
  await page.getByRole('button', {name: 'He olvidado mi contraseña', exact: true}).click();
  await page.locator('#webSyncEmail').fill(address);
  await page.getByRole('button', {name: 'Enviar enlace de recuperación', exact: true}).click();
  await page.getByText('Si hay una cuenta con ese correo, te llegará el enlace de recuperación.', {exact: true}).waitFor();
  const list = await fetch(authOrigin + '/emulator/v1/projects/' + projectId + '/oobCodes');
  assert.equal(list.status, 200);
  const {oobCodes} = await list.json();
  const recovery = oobCodes.find(entry => entry.email === address && entry.requestType === 'PASSWORD_RESET');
  assert.ok(recovery?.oobCode);
  const nextPassword = 'Rumbo-recuperado-2026!';
  async function send(action, body) {
    return fetch(authOrigin + '/identitytoolkit.googleapis.com/v1/accounts:' + action + '?key=' + apiKey, {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
    });
  }
  assert.equal((await send('resetPassword', {oobCode: recovery.oobCode, newPassword: nextPassword})).status, 200);
  assert.equal((await send('resetPassword', {oobCode: recovery.oobCode, newPassword: nextPassword})).status, 400);
  assert.equal((await send('signInWithPassword', {email: address, password, returnSecureToken: true})).status, 400);
  await page.getByRole('button', {name: 'Volver a iniciar sesión', exact: true}).click();
  await page.locator('#webSyncEmail').fill(address);
  await page.locator('#webSyncPassword').fill(nextPassword);
  await sheet(page).getByRole('button', {name: 'Iniciar sesión', exact: true}).click();
  await ready(page);
  assert.equal(await page.evaluate(() => localAccount.uid), uid);
});

auditTest('reglas reales en Firestore emulado: lectura y escritura del propietario, aislamiento y formato', async () => {
  const owner = await authAccount(), other = await authAccount();
  const collection = `${firestoreOrigin}/v1/projects/${projectId}/databases/(default)/documents/users/${owner.localId}/rumbo`;
  const fields = (revision, json = '{}') => ({fields: {json: {stringValue: json}, revision: {integerValue: String(revision)}}});
  async function check(expected, token, method = 'GET', body, path = '/state') {
    const response = await fetch(collection + path, {
      method, headers: {...(token ? {Authorization: 'Bearer ' + token} : {}),
        ...(body ? {'Content-Type': 'application/json'} : {})}, body: body && JSON.stringify(body),
    });
    const payload = await response.text();
    assert.equal(response.status, expected, method + ' ' + path + ' → ' + payload.slice(0, 300));
  }
  await check(403, null);
  await check(403, other.idToken, 'PATCH', fields(1));
  await check(403, owner.idToken, 'PATCH', fields(2));
  await check(403, owner.idToken, 'PATCH', {fields: {revision: {integerValue: '1'}}});
  await check(403, owner.idToken, 'PATCH', fields(1, 'a'.repeat(900001)));
  await check(403, owner.idToken, 'PATCH', {...fields(1), fields: {...fields(1).fields, extraneous: {booleanValue: true}}});
  await check(403, owner.idToken, 'PATCH', fields(1), '/other');
  await check(200, owner.idToken, 'PATCH', fields(1));
  await check(200, owner.idToken);
  await check(403, other.idToken);
  await check(403, null);
  await check(403, other.idToken, 'PATCH', fields(2));
  await check(403, other.idToken, 'DELETE');
  await check(403, owner.idToken, 'DELETE');
  await check(403, owner.idToken, 'GET', undefined, '');
  await check(403, owner.idToken, 'PATCH', fields(3));
  await check(200, owner.idToken, 'PATCH', fields(2));
});

import config from './firebase-config.mjs?v=4';
import {createAccountSync, mergeChanges} from './sync-core.mjs?v=4';

const sdkUrl = 'https://www.gstatic.com/firebasejs/13.3.0/';

function decode(snapshot) {
  if (!snapshot.exists()) return null;
  const {json, revision} = snapshot.data();
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('Revisión no válida');
  const value = parseState(json);
  const {_rumboReceipts: receipts = [], ...state} = value;
  if (!Array.isArray(receipts) || receipts.length > 128 ||
      receipts.some(id => typeof id !== 'string' || id.length > 32)) throw new Error('Confirmaciones no válidas');
  return {state: hydrate(state), revision, receipts};
}

function start() {
  let sdk, loading, live, stopSnapshot, waitTimer, accountReady = false;
  const signedOutKey = KEY + '.signedOut';
  const merge = (local, remote, base) => {
    if (!base && local.setup && remote.setup && local.resetAt === remote.resetAt) {
      return mergeChanges(remote, local, {...defaults(), setup: true, resetAt: local.resetAt}, mergeStates);
    }
    return mergeChanges(local, remote, base, mergeStates);
  };
  if (localAccount && (localAccount.project !== config.projectId || readLocal(signedOutKey))) switchAccount(null);
  let phase = navigator.onLine ? 'connecting' : 'offline', storageError = false;
  const copy = {
    connecting: 'Buscando tus datos en la nube…',
    saving: 'Subiendo tus cambios…',
    ready: 'Tus datos están sincronizados.',
    offline: 'Sin conexión a Firebase. Los cambios quedan en este dispositivo hasta que vuelva.',
    error: 'Firebase no ha podido sincronizar tus datos. Puedes volver a intentarlo.',
    full: 'Tus datos superan el espacio de la copia en la nube. Se guardan en este dispositivo.',
  };
  const guest = () => readLocal(KEY);
  const hasGuest = () => {
    const data = guest();
    return !!data && data.setup !== false && profile?.guestImportedAt === undefined &&
      (!S.resetAt || data.updatedAt > S.resetAt);
  };
  const canImport = () => accountReady || (profile?.revision || 0) > 0;
  const statusText = () => storageError
    ? 'Este dispositivo no ha podido guardar una copia local. Conéctate para terminar de sincronizar.'
    : phase === 'ready' && profile?.pending
      ? 'Hay cambios pendientes de subir.'
      : copy[phase];

  function status(next) {
    const wasWaiting = webSync.waiting();
    phase = next;
    if (wasWaiting !== webSync.waiting()) render();
    const message = $('#webSyncStatus');
    if (message) message.textContent = statusText();
    const button = $('#webSyncImport');
    if (button) button.disabled = !canImport();
    const retry = $('#webSyncRetry');
    if (retry) retry.style.display = ['error', 'offline'].includes(phase) ? '' : 'none';
    if (phase === 'ready') void recoverDraft();
  }

  let recovering = false;
  async function recoverDraft() {
    if (recovering || !localAccount || !navigator.locks || profile.pending) return;
    recovering = true;
    const account = localAccount, prefix = draftPrefix(account);
    try {
      const keys = Object.keys(localStorage).filter(key => key.startsWith(prefix) && key !== draftKey(account));
      for (const key of keys) {
        const adopted = await navigator.locks.request(KEY + '.writer.' + key.slice(prefix.length),
          {ifAvailable: true}, lock => {
            if (!lock || account !== localAccount || profile.pending) return false;
            const draft = readLocal(key);
            if (!draft?.pending) return false;
            storageError = !applyAccountProfile(draft);
            if (!storageError) localStorage.removeItem(key);
            live?.changed();
            return true;
          });
        if (adopted) {status(phase);break;}
      }
    } catch {
      storageError = true;
      status(phase);
    } finally {
      recovering = false;
    }
  }

  function openAccount(mode = 'login', message = '') {
    const header = '<div class="between"><h2 style="margin:0">Sincronización y cuenta</h2>'
      + '<button class="navb" data-act="close" aria-label="Cerrar">' + ic('x') + '</button></div>';
    if (localAccount) {
      const importButton = hasGuest() ? `
        <div class="note">Hay datos guardados aquí. Puedes incorporar tus exámenes, notas e historial a esta cuenta.</div>
        <button class="btn" style="margin-top:12px" id="webSyncImport" data-act="webSyncImport"
          ${canImport() ? '' : 'disabled'}>Incorporar mis datos a esta cuenta</button>` : '';
      sheet(`${header}<div class="mut" style="margin-top:10px">${h(localAccount.email || 'Cuenta en este dispositivo')}</div>
        <div class="note" id="webSyncStatus" role="status">${h(statusText())}</div>
        ${importButton}
        <button class="btn ghost" style="margin-top:12px;${['error', 'offline'].includes(phase) ? '' : 'display:none'}"
          id="webSyncRetry" data-act="webSyncRetry">Volver a intentar</button>
        <button class="btn ghost" style="margin-top:12px" data-act="webSyncLogout">Cerrar sesión</button>`);
      return;
    }
    const register = mode === 'register', reset = mode === 'reset';
    const submit = reset ? 'Enviar enlace de recuperación' : register ? 'Crear cuenta' : 'Iniciar sesión';
    sheet(`${header}<p class="mut small">Usa la misma cuenta en el ordenador y en el iPhone.</p>
      <form id="webSyncForm">
        <label class="f" for="webSyncEmail">Correo electrónico</label>
        <input class="inp" id="webSyncEmail" type="email" autocomplete="username" required>
        ${reset ? '' : `<label class="f" for="webSyncPassword">Contraseña de Rumbo</label>
        <input class="inp" id="webSyncPassword" type="password"
          autocomplete="${register ? 'new-password' : 'current-password'}" ${register ? 'minlength="8"' : ''} required>`}
        <p class="mut small" role="status" id="webSyncFormMessage">${h(message)}</p>
        <button class="btn" type="submit">${submit}</button>
      </form>
      ${mode === 'login' ? `<button class="link" data-act="webSyncMode" data-mode="register">Crear una cuenta</button>
        <button class="link" data-act="webSyncMode" data-mode="reset">He olvidado mi contraseña</button>`
        : '<button class="link" data-act="webSync">Volver a iniciar sesión</button>'}`);
    $('#webSyncForm').addEventListener('submit', event => {
      event.preventDefault();
      submitAccount(event.currentTarget, mode);
    });
  }

  function stop() {
    live?.stop();
    stopSnapshot?.();
    clearTimeout(waitTimer);
    live = null;
    stopSnapshot = null;
    accountReady = false;
  }

  function connect(user) {
    stop();
    storageError = false;
    const viewOpen = !!($('#webSyncForm') || $('#webSyncStatus'));
    const account = user ? {project: config.projectId, uid: user.uid, email: user.email || ''} : null;
    phase = navigator.onLine ? 'connecting' : 'offline';
    if (account?.uid !== localAccount?.uid || account?.project !== localAccount?.project) {
      if (!viewOpen && sheetOpen()) closeSheet();
      switchAccount(account);
    } else if (account) localAccount.email = account.email;
    if (viewOpen) openAccount();
    if (!user) return;
    const {fs, db} = sdk;
    const ref = fs.doc(db, 'users', user.uid, 'rumbo', 'state');
    live = createAccountSync({
      read: () => profile,
      write: next => {storageError = !applyAccountProfile(next);},
      merge,
      async transact(update) {
        return fs.runTransaction(db, async tx => {
          const remote = decode(await tx.get(ref)), next = update(remote);
          if (next !== remote) {
            const json = JSON.stringify({...next.state, _rumboReceipts: next.receipts});
            if (new TextEncoder().encode(json).length > 900000) throw Object.assign(new Error('Copia demasiado grande'), {code: 'large'});
            tx.set(ref, {json, revision: next.revision});
          }
          return next;
        });
      },
      status,
    });
    void recoverDraft();
    const connection = live;
    waitTimer = setTimeout(() => status('offline'), 5000);
    stopSnapshot = fs.onSnapshot(ref, {includeMetadataChanges: true}, snapshot => {
      if (live !== connection || snapshot.metadata.hasPendingWrites) return;
      if (snapshot.metadata.fromCache) {
        if (accountReady || !navigator.onLine) connection.offline();
        return;
      }
      clearTimeout(waitTimer);
      try {
        const record = decode(snapshot);
        accountReady = true;
        connection.receive(record);
      } catch {
        accountReady = false;
        connection.offline();
        status('error');
      }
    }, () => {
      if (live !== connection) return;
      clearTimeout(waitTimer);
      connection.offline();
      status('error');
    });
  }

  async function loadSdk() {
    if (sdk) return sdk;
    if (!navigator.onLine) throw Object.assign(new Error('Sin conexión'), {code: 'auth/network-request-failed'});
    if (!loading) {
      loading = Promise.all([
        import(sdkUrl + 'firebase-app.js'),
        import(sdkUrl + 'firebase-auth.js'),
        import(sdkUrl + 'firebase-firestore.js'),
      ]).then(async ([appSdk, authSdk, fs]) => {
        const app = appSdk.initializeApp(config);
        const auth = authSdk.getAuth(app);
        auth.languageCode = 'es';
        const safari = devInfo().os === 'ios' || /Version\/[\d.]+ Safari\//.test(navigator.userAgent);
        const db = safari ? fs.initializeFirestore(app, {experimentalForceLongPolling: true}) : fs.getFirestore(app);
        sdk = {authSdk, auth, fs, db};
        authSdk.onAuthStateChanged(auth, user => {
          if (user && readLocal(signedOutKey)) {
            authSdk.signOut(auth).catch(() => status('error'));
            return;
          }
          if (!user && readLocal(signedOutKey)) localStorage.removeItem(signedOutKey);
          connect(user);
        }, () => status('error'));
        if (localAccount) {
          clearTimeout(waitTimer);
          waitTimer = setTimeout(() => status('offline'), 5000);
        }
        return sdk;
      }).catch(error => {
        loading = null;
        if (localAccount) status('offline');
        throw error;
      });
    }
    return loading;
  }

  async function submitAccount(form, mode) {
    const button = form.querySelector('button[type="submit"]');
    const message = form.querySelector('#webSyncFormMessage');
    const email = form.querySelector('#webSyncEmail').value.trim();
    const password = form.querySelector('#webSyncPassword')?.value;
    button.disabled = true;
    message.textContent = 'Conectando…';
    try {
      const {auth, authSdk} = await loadSdk();
      if (mode === 'reset') {
        await authSdk.sendPasswordResetEmail(auth, email);
        message.textContent = 'Si hay una cuenta con ese correo, te llegará el enlace de recuperación.';
      } else if (mode === 'register') {
        await authSdk.createUserWithEmailAndPassword(auth, email, password);
      } else {
        await authSdk.signInWithEmailAndPassword(auth, email, password);
      }
    } catch (error) {
      message.textContent = {
        'auth/invalid-credential': 'Revisa el correo y la contraseña.',
        'auth/wrong-password': 'Revisa el correo y la contraseña.',
        'auth/email-already-in-use': 'No se ha podido crear la cuenta. Puedes iniciar sesión o recuperar tu contraseña.',
        'auth/network-request-failed': 'Comprueba tu conexión y vuelve a intentarlo.',
        'auth/too-many-requests': 'Se han hecho demasiados intentos. Prueba más tarde.',
        'auth/weak-password': 'Elige una contraseña de al menos 8 caracteres.',
        'auth/password-does-not-meet-requirements': 'Elige una contraseña de al menos 8 caracteres.',
        'auth/user-not-found': mode === 'reset' ? 'Si hay una cuenta con ese correo, te llegará el enlace de recuperación.' : 'Revisa el correo y la contraseña.',
      }[error.code] || 'No se ha podido conectar con Firebase. Vuelve a intentarlo.';
    } finally {
      button.disabled = false;
    }
  }

  A.webSync = () => openAccount();
  A.webSyncMode = ({mode}) => openAccount(mode);
  A.webSyncImport = () => {
    if (!canImport() || !hasGuest()) return;
    const data = guest(), incoming = {...hydrate(data), timer: null, resetAt: S.resetAt};
    S = S.setup ? hydrate(merge(S, incoming, {...defaults(), setup: true, resetAt: S.resetAt})) : incoming;
    profile = {...profile, guestImportedAt: data.updatedAt || 0};
    save();
    render();
    openAccount();
    toast('Datos incorporados a tu cuenta en este dispositivo');
  };
  A.webSyncRetry = () => {
    if (sdk?.auth.currentUser) connect(sdk.auth.currentUser);
    else loadSdk().catch(() => {});
  };
  async function logout() {
    if (!sdk) {
      if (!writeLocal(signedOutKey, true)) {toast('No se ha podido cerrar sesión');return;}
      connect(null);
      return;
    }
    try {await sdk.authSdk.signOut(sdk.auth);}
    catch {toast('No se ha podido cerrar sesión');}
  }
  A.webSyncLogout = () => {
    if (storageError && profile?.pending) {
      ask('Hay cambios sin copia local. Si cierras sesión podrían perderse. Puedes exportarlos desde «Pasar mis datos».',
        'Cerrar sesión', logout, () => openAccount());
      return;
    }
    return logout();
  };

  webSync = {
    available: true,
    waiting: () => !!localAccount && !S.setup && phase === 'connecting',
    merge,
    submitted: () => live?.submitted(),
    changed(stored) {
      storageError = !stored;
      live?.changed();
      status(phase);
    },
  };
  render();
  void recoverDraft();
  addEventListener('offline', () => live?.offline());
  const resume = () => {
    if (sdk?.auth.currentUser && readLocal(signedOutKey)) {
      sdk.authSdk.signOut(sdk.auth).catch(() => status('error'));
    }
    if ((localAccount || readLocal(signedOutKey) || readLocal(ACCOUNT_KEY)) && navigator.onLine) loadSdk().catch(() => {});
    void recoverDraft();
  };
  addEventListener('online', resume);
  addEventListener('storage', event => {
    if ((event.key === signedOutKey && event.newValue) || (event.key === ACCOUNT_KEY && !event.newValue && !sdk)) connect(null);
    if (event.key === ACCOUNT_KEY || event.key === signedOutKey) resume();
  });
  document.addEventListener('visibilitychange', () => {if (!document.hidden) resume();});
  if (localAccount && navigator.onLine) waitTimer = setTimeout(() => status('offline'), 5000);
  resume();
}

if (navigator.locks && config?.projectId && config?.apiKey && config?.appId) start();

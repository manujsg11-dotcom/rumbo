# Rumbo

Plan de estudio para Bachillerato: exámenes, notas, horario, plan diario y calculadora de la PAU.

Ábrela en https://manujsg11-dotcom.github.io/rumbo/ y, en el iPhone, *Compartir → Añadir a pantalla de inicio*.
Puedes usar Rumbo sin cuenta. Para copiar tus datos a otro dispositivo a mano, abre *Perfil → Ajustes → Pasar mis datos a otro dispositivo*.

## Sincronización entre el PC y el iPhone

En una instalación con Firebase configurado, abre *Perfil → Ajustes → Sincronización y cuenta*. Crea tu cuenta en el dispositivo que ya tiene tus datos y pulsa **Incorporar mis datos a esta cuenta**. En el iPhone, abre Rumbo desde el icono de la pantalla de inicio y entra con el mismo correo y contraseña. Si es la primera vez que lo abres, el botón de inicio de sesión sale en la bienvenida.

Rumbo guarda cada cuenta en su propia copia local. Los cambios hechos sin conexión se conservan y se suben al volver a conectarte. El traspaso manual sigue disponible.

Las modificaciones de campos distintos se conservan. Si cambias el mismo campo en ambos dispositivos, prevalece la última escritura confirmada por Firebase. Un examen eliminado no reaparece por una edición atrasada. Para traer una copia de Claude Artifacts, usa **Pasar mis datos** en Claude y **Cargar datos** en Rumbo, con la cuenta de destino abierta. Los archivos de Claude conservan sus enlaces originales y su disponibilidad depende de los permisos y enlaces de Claude.

### Configuración de Firebase

- `firebase-config.mjs` contiene la configuración pública de la app web de Rumbo. La sincronización requiere un navegador con Web Locks. En los demás navegadores están disponibles el uso local y el traspaso manual.
- En el proyecto Rumbo, comprueba el plan **Spark**, la base **Cloud Firestore Standard**, el proveedor **Correo electrónico/contraseña** y el dominio `manujsg11-dotcom.github.io` en **Dominios autorizados**. Las reglas se encuentran en `firestore.rules`. `firestore.indexes.json` contiene las exenciones de índices para los dos campos que Rumbo nunca consulta por valor.
- El límite por copia de Firebase es 900 000 bytes. Al alcanzarlo, Rumbo mantiene los cambios localmente y permite exportarlos desde **Pasar mis datos**.
- Al cambiar los módulos o la configuración para una publicación, incrementa la versión de sus URL y del caché en `index.html`, `sync-web.mjs` y `sw.js`.

### Ejecutar las pruebas

`npm test` ejecuta las pruebas de planificación, fusión y Playwright. Para usar Edge instalado, define `RUMBO_BROWSER_CHANNEL=msedge`. La suite de Firebase se omite de forma predeterminada.

Para ejecutarla también, inicia `firebase emulators:start --only auth,firestore --project demo-rumbo-audit` desde esta carpeta. En otro terminal, define `RUMBO_EMULATOR=1` y ejecuta `npm test`. La suite usa el SDK oficial con los emuladores locales. Puedes definir `RUMBO_WEBKIT=1` para usar WebKit en el contexto de iPhone si has instalado ese navegador de Playwright.

### Probar en un iPhone antes de publicar

1. Conecta el PC y el iPhone a la misma red doméstica. En PowerShell ejecuta `ipconfig` y copia la IPv4 privada de la conexión activa. Desde esta carpeta ejecuta `./scripts/preview-iphone.ps1 -Address <IPv4>`, sustituyendo `<IPv4>` por esa dirección. El servidor escucha durante 30 minutos exclusivamente en esa IP. Si Windows pide acceso, usa solo la red privada.
2. Transfiere al iPhone por un canal de confianza el archivo `rumbo-iphone.cer` que indica la terminal. Instala el perfil de certificado y activa temporalmente la confianza para **Rumbo vista previa temporal** en **Ajustes → General → Información → Ajustes de confianza de los certificados**. El script genera un certificado nuevo cada vez y guarda únicamente su parte pública. [Instrucciones de Apple](https://support.apple.com/es-es/102390)
3. Abre en Safari la URL HTTPS que aparece en la terminal. Usa **Añadir a pantalla de inicio** y abre la app desde su icono. Inicia sesión con una cuenta de prueba. Verifica una edición en ambos sentidos y comprueba que un apunte editado en modo avión sobrevive al cierre y llega al PC cuando recuperas la conexión.
4. Para probar el correo de recuperación, cierra sesión en la cuenta de prueba y usa **He olvidado mi contraseña**. Abre el mensaje de Firebase, configura una contraseña nueva y vuelve a entrar desde el icono.
5. Al terminar, detén la vista previa con Ctrl+C y elimina el perfil de certificado del iPhone en **Ajustes → General → VPN y gestión de dispositivos**.

Edita la versión web en este repositorio. Para llevar la versión actual a Claude, regenera su fragmento con `node scripts/export-artifact.cjs ../app/index.html`.

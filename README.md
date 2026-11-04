
Este proyecto es una aplicación Node.js que utiliza Express para interactuar con la API de OpenAI. La aplicación está estructurada en módulos para facilitar la mantenibilidad y la escalabilidad.

## Estructura del Proyecto

```
mi-proyecto-node
├── src
│   ├── controllers
│   │   └── openaiController.js  # Controlador para manejar las solicitudes relacionadas con OpenAI
│   ├── routes
│   │   └── openaiRoutes.js      # Definición de rutas para los endpoints de OpenAI
│   ├── services
│   │   └── openaiService.js      # Lógica para interactuar con la API de OpenAI
│   │   └── refreshTokenKommo.js  # Lógica para refrescar el token de kommo cuando sea necesario
│   ├── utils
│   │   └── index.js              # Funciones utilitarias para el proyecto
│   ├── app.js                    # Inicialización de la aplicación Express
│   └── server.js                 # Archivo responsable de iniciar el servidor
├── .env                          # Variables de entorno para la configuración
├── package.json                  # Configuración del proyecto y dependencias
└── README.md                     # Documentación del proyecto
```

## Instalación

1. Clona el repositorio:
   ```
   git clone <URL_DEL_REPOSITORIO>
   ```

2. Navega al directorio del proyecto:
   ```
   cd Assistant-server
   ```

3. Instala las dependencias:
   ```
   npm install
   ```

4. Crea un archivo `.env` en la raíz del proyecto y agrega tus variables de entorno, como las claves de API necesarias.

## Uso

1. Inicia el servidor:
   ```
   npm start
   ```

2. Accede a la aplicación en tu navegador en `http://localhost:3000`.

## Contribuciones

### Kommo devuelve `401` / `Kommo: Authorization` al crear el salesbot

La ruta web `/ajax/v2/salesbot` rechazó la sesión. El token OAuth y las cookies
web son mecanismos distintos: renovar solamente el token no corrige unas cookies
rechazadas. El servicio conserva ahora todas las cookies aplicables al endpoint,
el User-Agent del navegador y la expiración de las cookies de autenticación,
limitada a un máximo de 48 horas.

Al iniciar se añaden, si faltan, tres columnas nullable a `kommo_sessions`:
`cookie_header`, `user_agent` y `expires_at`. Es una migración aditiva, sin borrar
filas ni usar `sync({ alter: true })`; el usuario de MySQL necesita permiso para
añadir columnas. Todas las operaciones de sesión esperan a que termine. Las
filas anteriores sin sesión completa se renuevan automáticamente en el primer uso.

Un rechazo de autenticación invalida solo la sesión que se utilizó y permite una
única renovación/recreación. Si falla otra vez, el envío se detiene y no se lanza
el bot posterior. Una respuesta HTML genérica 500 o un corte de conexión durante
la creación no se reintenta como si fuera un login expirado: la creación podría
haberse procesado. No se hacen reenvíos automáticos de mensajes afectados.

Si el login permanece en autorización, el servicio no guarda sus cookies. Revisa
credenciales, MFA, restricciones de acceso o permisos del usuario en Kommo.
La validación local usa sesiones y respuestas sintéticas; hay que verificar el
login de producción para confirmar la causa de un rechazo que persista.

### Chrome: `Resource temporarily unavailable (11)` / `EAGAIN`

Este error ocurre al crear un proceso o hilo del navegador, antes del login de
Kommo. No demuestra un error de credenciales. Puede deberse a límites de PIDs,
hilos, memoria o procesos del usuario; confirma la causa con las métricas del
contenedor. Al agotar cuatro intentos, el servicio registra PIDs/memoria de
cgroup, límites del proceso y el nombre de PID 1 (cuando esos archivos existen).
Después espera 60 segundos antes de permitir un nuevo ciclo. La deduplicación,
la cola de navegadores y esa pausa son por proceso Node; no coordinan réplicas.

En el contenedor Linux afectado, comprueba:

```sh
cat /sys/fs/cgroup/pids.current /sys/fs/cgroup/pids.max
cat /sys/fs/cgroup/pids.events
cat /sys/fs/cgroup/memory.current /sys/fs/cgroup/memory.max
cat /sys/fs/cgroup/memory.events
cat /proc/1/comm
ps -eo pid,ppid,stat,comm
```

Las rutas anteriores corresponden a cgroup v2; en v1 revisa el controlador
`/sys/fs/cgroup/pids/`. Si hay procesos Chrome huérfanos/zombis acumulados,
reinicia el contenedor afectado para recuperarlo y configura un init que recoja
hijos: `docker run --init ...` o `init: true` en el servicio de Docker Compose.
Si lo que se agota es un límite de PIDs o memoria, ajusta los recursos según las
métricas. El cooldown contiene los reintentos; no libera recursos ya agotados.
Referencia: [Puppeteer: troubleshooting](https://pptr.dev/troubleshooting).

`POST /api/session/refresh` devuelve HTTP 503 con `Retry-After` cuando Chrome no
puede arrancar por recursos agotados. Los clientes deben respetar esa pausa.
Un fallo al iniciar/enviar el salesbot se propaga y no dispara el bot posterior.
No reproduzcas automáticamente mensajes de clientes afectados: verifica primero
en Kommo si se ejecutó el envío para evitar duplicados.

### Envío de respuestas: pool de plantillas (igual que Cuentista)

Cada respuesta de la IA reescribe una plantilla fija por API
(`PATCH /api/v4/chats/templates`) y ejecuta su Salesbot fijo
(`POST /api/v4/bots/{id}/run`). No usa la sesión web ni Puppeteer, y las
plantillas aceptan emojis. Los pares viven en la tabla `kommo_template_slots`;
cada uno queda bloqueado 20 s tras usarse. Si todos están ocupados, el envío
espera a que uno se libere y nunca reutiliza uno bloqueado.

Las plantillas deben crearse por API (las creadas en la interfaz no se pueden
editar por API):

```sh
node scripts/kommoTemplatePool.js create 5 --yes   # crea plantillas y filas del pool
node scripts/kommoTemplatePool.js set-bot <template_id> <bot_id>
node scripts/kommoTemplatePool.js list
```

En Kommo, crea un Salesbot por plantilla con un solo paso "Enviar mensaje" que
use esa plantilla, y regístralo con `set-bot`. Mientras ninguna plantilla tenga
bot, se usa el envío anterior con bot temporal (requiere sesión web).

Las contribuciones son bienvenidas. Si deseas contribuir, por favor abre un issue o envía un pull request.

## Licencia

Este proyecto está bajo la Licencia MIT. Consulta el archivo LICENSE para más detalles.

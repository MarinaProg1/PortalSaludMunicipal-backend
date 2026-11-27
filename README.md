# Portal de Salud Municipal - Backend

API backend desarrollada con Node.js, Express, TypeScript y MongoDB.

## Requisitos

- Git
- Node.js y npm
- MongoDB local o una instancia accesible (por ejemplo, MongoDB Atlas)

## Clonar e instalar

```powershell
git clone https://github.com/MarinaProg1/PortalSaludMunicipal-backend.git
cd PortalSaludMunicipal-backend
npm install
```

## Configurar el entorno

Creá el archivo `.env` a partir del ejemplo:

```env
ENTORNO=Local
DATABASE_URL_ATLAS=<URI de MongoDB Atlas>
JWT_SECRET=<secreto aleatorio de al menos 32 caracteres>
FRONTEND_URL=http://localhost:5173
```

`DATABASE_URL_ATLAS` debe apuntar a una instancia de MongoDB disponible. Para
MongoDB Atlas, usá la URI de conexión provista por Atlas. `JWT_SECRET` es
obligatorio y debe tener al menos 32 caracteres. `FRONTEND_URL` debe ser el
origen del frontend; en desarrollo se usa `http://localhost:5173`. El puerto
se toma de `PORT` si está definido y, de lo contrario, se usa `3000`.

## Iniciar en desarrollo

Con MongoDB iniciado y el archivo `.env` configurado, ejecutá:

```powershell
npm run dev
```

El servidor informa la dirección en la consola. Por defecto, queda disponible en `http://localhost:3000`. Si no puede conectarse a MongoDB, la aplicación termina con un error de conexión.

## Compilar

```powershell
npm run build
```

## Scripts disponibles

- `npm run dev`: inicia la aplicación en modo desarrollo con recarga automática.
- `npm run build`: ejecuta el compilador de TypeScript.
- `npm start`: inicia la versión compilada desde `dist/app.js`.

## Deploy en Render

Hay dos opciones. La recomendada es crear el servicio desde el Blueprint incluido:

1. Subí los cambios a GitHub y, en Render, elegí **New > Blueprint**.
2. Conectá `MarinaProg1/PortalSaludMunicipal-backend` y seleccioná la rama
   que quieras desplegar. Render leerá `render.yaml` desde la raíz.
3. Antes de crear el servicio, completá las variables que Render solicita:
   - `DATABASE_URL_ATLAS`: URI de conexión a MongoDB Atlas.
   - `FRONTEND_URL`: URL de origen del frontend desplegado, sin una ruta final.
   El Blueprint genera `JWT_SECRET` automáticamente; no lo reemplaces por el
   valor de ejemplo ni lo subas al repositorio. `GROQ_URL`, `GROQ_MODEL` y
   `GROQ_API_KEY` son opcionales y solo hacen falta para la asistencia con IA.
4. En MongoDB Atlas, agregá a **Network Access** las direcciones de salida
   permitidas para Render. Para pruebas se puede permitir `0.0.0.0/0`, pero
   restringí el acceso cuando tengas disponibles las IPs de salida del servicio.
   Verificá también que el usuario de base de datos tenga acceso a la base
   indicada en la URI.
5. Creá el servicio y esperá a que termine el build y el deploy. Render te dará
   una URL `https://...onrender.com`; comprobá que `GET /healthz` responda
   `{"status":"ok"}` y probá una ruta de la API, por ejemplo
   `GET /api/v1/turnos` (requiere autenticación).

También podés elegir **New > Web Service** y configurar manualmente **Build
Command** como `npm ci --include=dev && npm run build` y **Start Command** como
`npm start`. Render asigna `PORT` automáticamente. El plan configurado en el
Blueprint es Free; podés cambiarlo desde Render según tus necesidades.

Los siguientes pushes a la rama conectada disparan nuevos deploys. Si el
frontend está en otro dominio, asegurate de actualizar `FRONTEND_URL` en Render
cuando cambie su URL.

## Paginación de listados

Los endpoints que listan registros aceptan `page` y `limit`. Si se omiten, se usa
la página `1` con `10` registros por página; `limit` admite hasta `100`.
Por ejemplo: `GET /api/v1/pacientes?page=2&limit=20`.

La respuesta mantiene la colección en `data` y agrega metadatos:

```json
{
  "ok": true,
  "message": "Pacientes obtenidos exitosamente",
  "data": [],
  "pagination": {
    "page": 2,
    "limit": 20,
    "total": 43,
    "totalPages": 3,
    "hasNextPage": true,
    "hasPreviousPage": true
  }
}
```

Los valores inválidos de `page` o `limit` devuelven HTTP 400. Los endpoints de
disponibilidad conservan todos los horarios y días del período consultado.

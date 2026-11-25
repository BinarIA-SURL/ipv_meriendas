# IPV Meriendas

Sistema Django sencillo de **IPV (Inventario de Precio de Venta)** para la venta de meriendas.
La interfaz sigue la plantilla "Inventario de almacen Excel Pro" (cabecera, cinta de opciones,
barra de formulas, tarjetas KPI, cuadricula tipo Excel, panel lateral y notificaciones).
Funciona **sin internet**: Tailwind (compilado), Lucide y las fuentes se sirven desde el propio proyecto.

## Productos iniciales

| Producto | U/M | Precio |
|---|---|---|
| Pan | Unidad | 45 CUP |
| Pan con queso | Unidad | 200 CUP |
| Vaso de malta | Vaso | 270 CUP |
| Pomito de malta | Pomo | 700 CUP |

## Instalacion (PowerShell, una sola vez)

```powershell
cd C:\ruta\a\ipv_meriendas
python -m venv venv
.\venv\Scripts\Activate.ps1        # si Windows lo bloquea: Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
pip install -r requirements.txt
python manage.py migrate
python manage.py seed_ipv
```

`seed_ipv` crea los grupos, los productos y dos usuarios con contrasena inicial `ipv12345`:

| Usuario | Rol |
|---|---|
| `dependienta` | selecciona la fecha del turno, consulta productos, precios y existencia; registra ventas y consulta el resumen |
| `economico` | abre y cierra turnos compartidos, registra entradas y gastos, administra productos y consulta reportes |
| `presidencia` | consulta los reportes económicos, administra usuarios del sistema e imprime comprobantes de transferencia |

Cambia las contrasenas apenas instales:

```powershell
python manage.py changepassword dependienta
python manage.py changepassword economico
```

Para habilitar Presidencia, crea un usuario desde `/admin/` y asignale el grupo **Presidencia**.
Luego Presidencia puede crear y editar usuarios, asignar los roles **Dependienta**, **Economico** o
**Presidencia**, activar o desactivar cuentas y cambiar contraseñas. Las cuentas superusuario aparecen
protegidas y solo se administran desde Django Admin. Un superusuario actua como usuario economico.

## Ejecutar en el servidor de la red local

```powershell
.\iniciar_servidor.ps1
```

El script muestra la direccion (por ejemplo `http://192.168.1.20:8000`) que se abre desde los celulares.
La primera vez, permite el puerto en el firewall (PowerShell como administrador):

```powershell
New-NetFirewallRule -DisplayName "IPV Meriendas" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow -Profile Private
```

Para desarrollo local: `python manage.py runserver 0.0.0.0:8000`.

## Como se calcula el IPV

| Col. | Campo | Calculo |
|---|---|---|
| A | Producto | editable (economico) |
| B | U/M | editable (economico) |
| C | Cant. inicial | cantidad final del dia anterior |
| D | Entradas | suma de entradas del dia |
| E | Existencia total | `=C+D` |
| F | Gastos | suma de gastos del dia (cuenta casa, no se cobran) |
| G | Cant. final | `=E-F-H` |
| H | Ventas | suma de ventas del dia |
| I | Precio unitario | editable (economico, solo desde la vista de hoy) |
| J | Importe total | suma de cantidad x precio vigente al vender |

Reglas importantes:

- La cantidad inicial se calcula sola a partir de todos los movimientos anteriores; no hay que "cerrar el dia".
- Cada venta guarda el precio del momento: cambiar un precio **no altera dias anteriores ni ventas ya hechas**.
- No se puede vender ni dar de gasto mas de lo disponible.
- Solo el usuario económico puede abrir/cerrar turnos, registrar entradas y gastos y eliminar movimientos. La dependienta registra ventas mientras haya un turno abierto. Cada sesión conserva la fecha seleccionada para el turno; no se permiten fechas futuras.
- Una venta puede incluir varios productos con una sola forma de pago. Si es **Transferencia** se puede tomar la foto
  desde el celular (la imagen se reduce automaticamente). Las fotos solo se ven con sesion iniciada.
- La dependienta puede entregar vouchers de internet precargados: Presidencia o la económica importa un CSV UTF-8
  con un código por fila (opcionalmente con encabezado `codigo` o `code`) desde **Herramientas → Cargar vouchers CSV**.
  El botón flotante **Generar voucher** muestra el siguiente código; al consumirlo deja de estar disponible y aparece
  con su hora en **Ventas** para el día de consumo. Los códigos duplicados ya cargados se informan y se omiten.
- La pantalla se sincroniza sola cada 15 segundos: un cambio de precio del economico aparece en el celular de la dependienta.
- La vista de la dependienta está optimizada para móviles e indica ventas del día, efectivo, transferencias y porcentaje vendido respecto a las entradas del día.

## Flujo del dia

1. La económica selecciona la fecha y pulsa **Abrir turno**. Ese turno habilita las operaciones de ambas usuarias para esa fecha.
2. **Registrar Entrada**: llega mercancía.
3. **Registrar Gasto**: consumo interno (cuenta casa, no se cobra).
4. **Registrar Venta**: la dependienta selecciona los productos y la forma de pago (con foto opcional para transferencia).
5. Al **Cerrar turno**, la económica confirma el cierre y ve el resumen de entradas, gastos, ventas, efectivo y transferencias. El cierre bloquea nuevos registros para esa fecha; la económica puede abrir otro turno para continuar.
6. La económica y Presidencia consultan **Reportes** de ventas por día, semana, mes, año o rango, recaudación por fecha y forma de pago e historial de movimientos con detalle de gastos. Presidencia también puede abrir e imprimir las imágenes de los comprobantes de transferencia. **Movimientos del Día** y **Exportar .XLSX** conservan el detalle del IPV.

## Respaldo

```powershell
.\respaldo.ps1
```

Copia `db.sqlite3` y la carpeta `media` (fotos) a `backups\<fecha>`. Hazlo al cierre de cada dia o semana.

## Pruebas

```powershell
python manage.py test ipv
```

## Estructura

```
ipv_meriendas/
  manage.py, requirements.txt, iniciar_servidor.ps1, respaldo.ps1
  ipv_meriendas/            settings.py, urls.py, wsgi.py
  ipv/
    models.py               Producto, Entrada, Gasto, Cobro, Venta
    services.py             calculo del IPV por fecha
    views.py                pagina, API JSON, permisos por rol, exportacion
    urls.py, admin.py, tests.py
    management/commands/seed_ipv.py
    templates/ipv/          ipv.html (pantalla principal), login.html
    static/ipv/             css, js/ipv.js, fonts, vendor/lucide.min.js
  tailwind/                 (opcional) fuentes para recompilar el CSS
```

## Cambiar el diseno (opcional)

Si agregas clases nuevas de Tailwind en las plantillas o en `ipv.js`, recompila el CSS (requiere Node.js):

```powershell
cd tailwind
npm install
npm run build
```


el id del ipv lleva ano, numero de mes y numero consecutuvo. ej 26-11-01
agregar en los gastos categorias de gastos administrativos y venta a terceros o por factura. estadisticas delos gastos portipo 
agregar los servicios al ipv aire 20, ponche moto 100, ponche carro 200, carga  vehiculo 150 y cargacelulares 50  carga de otros dispositivos 90 cup
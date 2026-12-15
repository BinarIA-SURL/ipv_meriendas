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
| `economico` | abre y cierra turnos compartidos, registra entradas y gastos (indicando quién los autoriza), administra productos y consulta reportes |
| `presidencia` | consulta los reportes económicos, administra usuarios del sistema e imprime comprobantes de transferencia |
| `secretaria` | consulta las transferencias y sus comprobantes por día e imprime el listado diario |

Cambia las contrasenas apenas instales:

```powershell
python manage.py changepassword dependienta
python manage.py changepassword economico
```

Para habilitar Presidencia, crea un usuario desde `/admin/` y asignale el grupo **Presidencia**.
Luego Presidencia puede crear y editar usuarios, asignar los roles **Dependienta**, **Economico**,
**Presidencia** o **Secretaria**, activar o desactivar cuentas y cambiar contraseñas. Las cuentas superusuario aparecen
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
| E | Cantidad total | `=C+D-preparados` |
| F | Gastos | suma de gastos del dia (cuenta casa, no se cobran) |
| G | Pan usado en preparados | cantidad de Pan simple consumida para preparar variantes |
| H | Pedidos pendientes (unid.) | productos entregados como pendientes en el dia |
| I | Importe pendiente (CUP) | valor de esos pedidos al precio guardado al entregarlos |
| J | Cant. final | `=E-F-H-K` |
| K | Ventas (unid.) | unidades de ventas directas que descuentan stock ese dia |
| L | Precio unitario | editable (economico, solo desde la vista de hoy) |
| M | Importe cobrado (CUP) | ingresos cobrados en el dia, incluidos pagos de pedidos pendientes anteriores |

Reglas importantes:

- La cantidad inicial se calcula sola a partir de todos los movimientos anteriores; no hay que "cerrar el dia".
- Al registrar una entrada para un producto cuyo nombre comienza con **Pan con** o **Panes con**, se descuenta 1 Pan simple por unidad preparada y aumenta el stock de la variante. Vender la variante solo descuenta su propio stock; vender Pan simple descuenta el stock de Pan.
- Los pedidos pendientes se muestran en columnas separadas de unidades e importe en la fecha de entrega, aunque se paguen despues. El pago se refleja como ingreso en la fecha en que se cobra; no vuelve a descontar el stock.
- Cada venta guarda el precio del momento: cambiar un precio **no altera dias anteriores ni ventas ya hechas**.
- Al registrar una venta se puede marcar **Dejar pedido pendiente** e indicar quién se lleva el pedido. Puede incluir cualquier producto; descuenta el inventario al entregarlo y queda visible en los turnos siguientes. Al marcarlo como pagado se registra el ingreso con el método de pago elegido, sin volver a descontar el inventario.
- Al registrar un gasto, la económica debe indicar el nombre de la persona que lo autoriza; queda disponible en el historial.
- No se puede vender ni dar de gasto mas de lo disponible.
- Solo el usuario económico puede abrir/cerrar turnos, registrar entradas y gastos y eliminar movimientos. La dependienta registra ventas mientras haya un turno abierto. Cada sesión conserva la fecha seleccionada para el turno; no se permiten fechas futuras.
- Una venta puede incluir varios productos con una sola forma de pago. Si es **Transferencia** se debe indicar quién
  la autorizó y quién la realizó; también se puede tomar la foto desde el celular (la imagen se reduce automaticamente).
  Estos datos aparecen en los reportes, el historial y los comprobantes impresos. Las fotos solo se ven con sesion iniciada.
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
6. La económica y Presidencia consultan **Reportes** por día, semana, mes, año o rango, con ventas, gastos estimados a precio actual, nombre de quien los autorizó e historial detallado. Secretaría selecciona un día para consultar e imprimir todas sus transferencias y comprobantes. **Movimientos del Día** y **Exportar .XLSX** conservan el detalle del IPV.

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


Los cierres diarios reciben un folio único por mes en formato `AA-MM-NN`. Los gastos de inventario se clasifican como cuenta casa, gasto administrativo o venta a terceros/por factura; los reportes muestran importes estimados por categoría.
agregar los servicios al ipv aire 20, ponche moto 100, ponche carro 200, carga  vehiculo 150 y cargacelulares 50  carga de otros dispositivos 90 cup
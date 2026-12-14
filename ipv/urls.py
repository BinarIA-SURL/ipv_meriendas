from django.urls import path

from . import views

urlpatterns = [
    path("", views.ipv_view, name="ipv"),
    path("api/ipv/", views.api_ipv, name="api_ipv"),
    path("api/movimientos/", views.api_movimientos, name="api_movimientos"),
    path("api/vouchers/disponible/", views.voucher_disponible, name="voucher_disponible"),
    path("api/vouchers/consumir/", views.consumir_voucher, name="consumir_voucher"),
    path("api/vouchers/importar/", views.importar_vouchers, name="importar_vouchers"),
    path("api/entradas/nueva/", views.registrar_entrada, name="registrar_entrada"),
    path("api/gastos/nuevo/", views.registrar_gasto, name="registrar_gasto"),
    path("api/ventas/nueva/", views.registrar_venta, name="registrar_venta"),
    path("api/pedidos-pendientes/", views.api_pedidos_pendientes, name="api_pedidos_pendientes"),
    path(
        "api/pedidos-pendientes/<int:pk>/pagar/",
        views.pagar_pedido_pendiente,
        name="pagar_pedido_pendiente",
    ),
    path("api/turnos/abrir/", views.abrir_turno, name="abrir_turno"),
    path("api/turnos/cerrar/", views.cerrar_turno, name="cerrar_turno"),
    path("api/movimientos/eliminar/", views.eliminar_movimiento, name="eliminar_movimiento"),
    path("api/reportes/", views.api_reportes, name="api_reportes"),
    path("api/usuarios/", views.api_usuarios, name="api_usuarios"),
    path("api/usuarios/gestionar/", views.gestionar_usuario, name="gestionar_usuario"),
    path("comprobantes/<int:pk>/imprimir/", views.imprimir_comprobante, name="imprimir_comprobante"),
    path("api/productos/nuevo/", views.nuevo_producto, name="nuevo_producto"),
    path("api/productos/<int:pk>/editar/", views.editar_producto, name="editar_producto"),
    path("exportar/", views.exportar_excel, name="exportar"),
]

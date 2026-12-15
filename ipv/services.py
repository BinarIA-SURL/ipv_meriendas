"""Cálculo del IPV (Inventario de Precio de Venta) por fecha."""
import unicodedata
from decimal import Decimal

from django.db.models import DecimalField, ExpressionWrapper, F, Sum
from django.utils import timezone

from .models import Cobro, Entrada, Gasto, LineaPedidoPendiente, Producto, Venta

IMPORTE = ExpressionWrapper(
    F("cantidad") * F("precio_unitario"),
    output_field=DecimalField(max_digits=14, decimal_places=2),
)
def _por_producto(qs):
    return {r["producto"]: r["t"] or 0 for r in qs.order_by().values("producto").annotate(t=Sum("cantidad"))}


def _sumar_por_producto(*cantidades):
    total = {}
    for cantidad in cantidades:
        for producto_id, unidades in cantidad.items():
            total[producto_id] = total.get(producto_id, 0) + unidades
    return total


def _pedidos_pendientes_por_producto(qs):
    return {
        fila["producto"]: {
            "cantidad": fila["unidades"] or 0,
            "importe": fila["importe"] or Decimal("0"),
        }
        for fila in qs.order_by().values("producto").annotate(
            unidades=Sum("cantidad"),
            importe=Sum(IMPORTE),
        )
    }


def _num(valor):
    """Decimal -> int o float limpio para JSON."""
    valor = Decimal(valor or 0)
    return int(valor) if valor == valor.to_integral_value() else float(valor)


def _nombre_normalizado(nombre):
    sin_acentos = "".join(
        caracter for caracter in unicodedata.normalize("NFKD", nombre.casefold())
        if not unicodedata.combining(caracter)
    )
    return " ".join(sin_acentos.split())


def es_variante_pan(producto):
    nombre = _nombre_normalizado(producto.nombre)
    return nombre.startswith(("pan con ", "panes con "))


def producto_pan_base():
    return next(
        (producto for producto in Producto.objects.only("id", "nombre") if _nombre_normalizado(producto.nombre) == "pan"),
        None,
    )


def importes_por_forma(fecha):
    ventas_dia = Venta.objects.filter(cobro__fecha=fecha)
    return {
        r["cobro__forma_pago"]: r["t"] or Decimal("0")
        for r in ventas_dia.order_by().values("cobro__forma_pago").annotate(t=Sum(IMPORTE))
    }


def ipv_del_dia(fecha):
    """Devuelve las filas del IPV de `fecha` y los totales del día.

    Cantidad inicial = final del día anterior (acumulado de todo lo anterior a `fecha`).
    Cantidad total   = inicial + entradas - pan usado en preparaciones.
    Cantidad final   = total - gastos - pedidos pendientes - ventas directas.
    Importe pendiente = valor de los pedidos entregados como pendientes ese día.
    Importe cobrado  = suma de las ventas cobradas ese día.
    """
    productos = list(Producto.objects.filter(activo=True))

    ent_prev = _por_producto(Entrada.objects.filter(fecha__lt=fecha))
    gas_prev = _por_producto(Gasto.objects.filter(fecha__lt=fecha))
    ven_prev = _sumar_por_producto(
        _por_producto(Venta.objects.filter(cobro__fecha__lt=fecha, descuenta_inventario=True)),
        _por_producto(LineaPedidoPendiente.objects.filter(pedido__fecha__lt=fecha)),
    )

    ent = _por_producto(Entrada.objects.filter(fecha=fecha))
    pan_base = producto_pan_base()
    pan_preparado_prev = Entrada.objects.filter(fecha__lt=fecha).aggregate(
        total=Sum("cantidad_pan_consumido")
    )["total"] or 0
    pan_preparado_hoy = Entrada.objects.filter(fecha=fecha).aggregate(
        total=Sum("cantidad_pan_consumido")
    )["total"] or 0
    gas = _por_producto(Gasto.objects.filter(fecha=fecha))
    ventas_dia = Venta.objects.filter(cobro__fecha=fecha)
    ven = _por_producto(ventas_dia.filter(descuenta_inventario=True))
    pedidos = _pedidos_pendientes_por_producto(LineaPedidoPendiente.objects.filter(pedido__fecha=fecha))

    importes = {
        r["producto"]: r["t"] or Decimal("0")
        for r in ventas_dia.order_by().values("producto").annotate(t=Sum(IMPORTE))
    }
    ultimo_precio = {}
    for v in ventas_dia.order_by("cobro__creado", "id").only("producto_id", "precio_unitario"):
        ultimo_precio[v.producto_id] = v.precio_unitario

    filas = []
    for p in productos:
        es_pan_base = pan_base is not None and p.id == pan_base.id
        inicial = (
            ent_prev.get(p.id, 0) - gas_prev.get(p.id, 0) - ven_prev.get(p.id, 0)
            - (pan_preparado_prev if es_pan_base else 0)
        )
        entradas = ent.get(p.id, 0)
        gastos = gas.get(p.id, 0)
        ventas = ven.get(p.id, 0)
        pedido_pendiente = pedidos.get(p.id, {})
        pedidos_pendientes = pedido_pendiente.get("cantidad", 0)
        importe_pendiente = pedido_pendiente.get("importe", Decimal("0"))
        preparados = pan_preparado_hoy if es_pan_base else 0
        existencia = inicial + entradas - preparados
        filas.append(
            {
                "id": p.id,
                "nombre": p.nombre,
                "unidad": p.unidad,
                "foto": p.foto.url if p.foto else "",
                "es_pan_base": pan_base is not None and p.id == pan_base.id,
                "es_variante_pan": es_variante_pan(p),
                "inicial": inicial,
                "entradas": entradas,
                "existencia": existencia,
                "gastos": gastos,
                "preparados": preparados,
                "pedidos_pendientes": pedidos_pendientes,
                "importe_pendiente": _num(importe_pendiente),
                "final": existencia - gastos - pedidos_pendientes - ventas,
                "ventas": ventas,
                "precio": _num(ultimo_precio.get(p.id, p.precio)),
                "precio_actual": _num(p.precio),
                "importe": _num(importes.get(p.id, 0)),
            }
        )

    por_forma = importes_por_forma(fecha)
    unidades_entradas = sum(ent.values()) - pan_preparado_hoy
    totales = {
        "importe": _num(sum(importes.values(), Decimal("0"))),
        "efectivo": _num(por_forma.get(Cobro.EFECTIVO, 0)),
        "transferencia": _num(por_forma.get(Cobro.TRANSFERENCIA, 0)),
        "unidades_vendidas": sum(ven.values()),
        "unidades_pendientes": sum(fila["cantidad"] for fila in pedidos.values()),
        "importe_pendiente": _num(sum((fila["importe"] for fila in pedidos.values()), Decimal("0"))),
        "unidades_entradas": unidades_entradas,
        "porcentaje_vendido_entradas": (
            round(sum(ven.values()) * 100 / unidades_entradas, 1) if unidades_entradas else 0
        ),
        "agotados": sum(1 for f in filas if f["final"] <= 0),
        "productos": len(filas),
    }
    return {"fecha": fecha.isoformat(), "filas": filas, "totales": totales}


def disponible(producto, fecha):
    """Cantidad final del producto al cierre de `fecha`."""
    ent = Entrada.objects.filter(producto=producto, fecha__lte=fecha).aggregate(t=Sum("cantidad"))["t"] or 0
    gas = Gasto.objects.filter(producto=producto, fecha__lte=fecha).aggregate(t=Sum("cantidad"))["t"] or 0
    ven = Venta.objects.filter(
        producto=producto, cobro__fecha__lte=fecha, descuenta_inventario=True
    ).aggregate(t=Sum("cantidad"))["t"] or 0
    pedidos = LineaPedidoPendiente.objects.filter(
        producto=producto, pedido__fecha__lte=fecha
    ).aggregate(t=Sum("cantidad"))["t"] or 0
    pan_consumido = 0
    if _nombre_normalizado(producto.nombre) == "pan":
        pan_consumido = Entrada.objects.filter(fecha__lte=fecha).aggregate(
            total=Sum("cantidad_pan_consumido")
        )["total"] or 0
    return ent - gas - ven - pedidos - pan_consumido


def _hora(dt):
    return timezone.localtime(dt).strftime("%H:%M")


def movimientos_del_dia(fecha):
    def simple(qs):
        return [
            {
                "id": m.id,
                "producto": m.producto.nombre,
                "cantidad": m.cantidad,
                "nota": m.nota,
                "unidad": m.producto.unidad,
                "precio": _num(m.producto.precio),
                "importe": _num(m.cantidad * m.producto.precio),
                "categoria": m.categoria if isinstance(m, Gasto) else "",
                "categoria_texto": m.get_categoria_display() if isinstance(m, Gasto) else "",
                "usuario": m.usuario.get_username() if m.usuario else "",
                "hora": _hora(m.creado),
                "autorizado_por": getattr(m, "autorizado_por", ""),
                "cantidad_pan_consumido": getattr(m, "cantidad_pan_consumido", 0),
            }
            for m in qs.select_related("producto", "usuario").order_by("creado")
        ]

    cobros = []
    qs = (
        Cobro.objects.filter(fecha=fecha)
        .select_related("usuario", "pedido_pendiente")
        .prefetch_related("lineas__producto")
        .order_by("creado")
    )
    for c in qs:
        lineas = [
            {
                "producto": l.producto.nombre,
                "cantidad": l.cantidad,
                "precio": _num(l.precio_unitario),
                "importe": _num(l.importe),
            }
            for l in c.lineas.all()
        ]
        cobros.append(
            {
                "id": c.id,
                "forma_pago": c.forma_pago,
                "forma_pago_texto": c.get_forma_pago_display(),
                "total": _num(sum((l.importe for l in c.lineas.all()), Decimal("0"))),
                "foto": c.foto_transferencia.url if c.foto_transferencia else "",
                "usuario": c.usuario.get_username() if c.usuario else "",
                "hora": _hora(c.creado),
                "transferencia_autorizada_por": c.transferencia_autorizada_por,
                "transferencia_realizada_por": c.transferencia_realizada_por,
                "pedido_pendiente": c.pedido_pendiente.nombre_cliente if c.pedido_pendiente_id else "",
                "lineas": lineas,
            }
        )

    return {
        "fecha": fecha.isoformat(),
        "entradas": simple(Entrada.objects.filter(fecha=fecha)),
        "gastos": simple(Gasto.objects.filter(fecha=fecha)),
        "cobros": cobros,
    }

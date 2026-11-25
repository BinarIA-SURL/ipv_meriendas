"""Cálculo del IPV (Inventario de Precio de Venta) por fecha."""
from decimal import Decimal

from django.db.models import DecimalField, ExpressionWrapper, F, Sum
from django.utils import timezone

from .models import Cobro, Entrada, Gasto, Producto, Venta

IMPORTE = ExpressionWrapper(
    F("cantidad") * F("precio_unitario"),
    output_field=DecimalField(max_digits=14, decimal_places=2),
)


def _por_producto(qs):
    return {r["producto"]: r["t"] or 0 for r in qs.order_by().values("producto").annotate(t=Sum("cantidad"))}


def _num(valor):
    """Decimal -> int o float limpio para JSON."""
    valor = Decimal(valor or 0)
    return int(valor) if valor == valor.to_integral_value() else float(valor)


def importes_por_forma(fecha):
    ventas_dia = Venta.objects.filter(cobro__fecha=fecha)
    return {
        r["cobro__forma_pago"]: r["t"] or Decimal("0")
        for r in ventas_dia.order_by().values("cobro__forma_pago").annotate(t=Sum(IMPORTE))
    }


def ipv_del_dia(fecha):
    """Devuelve las filas del IPV de `fecha` y los totales del día.

    Cantidad inicial = final del día anterior (acumulado de todo lo anterior a `fecha`).
    Existencia total = inicial + entradas.
    Cantidad final   = existencia total - gastos - ventas.
    Importe          = suma de (cantidad x precio vigente al vender).
    """
    productos = list(Producto.objects.filter(activo=True))

    ent_prev = _por_producto(Entrada.objects.filter(fecha__lt=fecha))
    gas_prev = _por_producto(Gasto.objects.filter(fecha__lt=fecha))
    ven_prev = _por_producto(Venta.objects.filter(cobro__fecha__lt=fecha))

    ent = _por_producto(Entrada.objects.filter(fecha=fecha))
    gas = _por_producto(Gasto.objects.filter(fecha=fecha))
    ventas_dia = Venta.objects.filter(cobro__fecha=fecha)
    ven = _por_producto(ventas_dia)

    importes = {
        r["producto"]: r["t"] or Decimal("0")
        for r in ventas_dia.order_by().values("producto").annotate(t=Sum(IMPORTE))
    }
    ultimo_precio = {}
    for v in ventas_dia.order_by("cobro__creado", "id").only("producto_id", "precio_unitario"):
        ultimo_precio[v.producto_id] = v.precio_unitario

    filas = []
    for p in productos:
        inicial = ent_prev.get(p.id, 0) - gas_prev.get(p.id, 0) - ven_prev.get(p.id, 0)
        entradas = ent.get(p.id, 0)
        gastos = gas.get(p.id, 0)
        ventas = ven.get(p.id, 0)
        existencia = inicial + entradas
        filas.append(
            {
                "id": p.id,
                "nombre": p.nombre,
                "unidad": p.unidad,
                "foto": p.foto.url if p.foto else "",
                "inicial": inicial,
                "entradas": entradas,
                "existencia": existencia,
                "gastos": gastos,
                "final": existencia - gastos - ventas,
                "ventas": ventas,
                "precio": _num(ultimo_precio.get(p.id, p.precio)),
                "precio_actual": _num(p.precio),
                "importe": _num(importes.get(p.id, 0)),
            }
        )

    por_forma = importes_por_forma(fecha)
    totales = {
        "importe": _num(sum(importes.values(), Decimal("0"))),
        "efectivo": _num(por_forma.get(Cobro.EFECTIVO, 0)),
        "transferencia": _num(por_forma.get(Cobro.TRANSFERENCIA, 0)),
        "unidades_vendidas": sum(ven.values()),
        "unidades_entradas": sum(ent.values()),
        "porcentaje_vendido_entradas": (
            round(sum(ven.values()) * 100 / sum(ent.values()), 1) if sum(ent.values()) else 0
        ),
        "agotados": sum(1 for f in filas if f["final"] <= 0),
        "productos": len(filas),
    }
    return {"fecha": fecha.isoformat(), "filas": filas, "totales": totales}


def disponible(producto, fecha):
    """Cantidad final del producto al cierre de `fecha`."""
    ent = Entrada.objects.filter(producto=producto, fecha__lte=fecha).aggregate(t=Sum("cantidad"))["t"] or 0
    gas = Gasto.objects.filter(producto=producto, fecha__lte=fecha).aggregate(t=Sum("cantidad"))["t"] or 0
    ven = Venta.objects.filter(producto=producto, cobro__fecha__lte=fecha).aggregate(t=Sum("cantidad"))["t"] or 0
    return ent - gas - ven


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
                "usuario": m.usuario.get_username() if m.usuario else "",
                "hora": _hora(m.creado),
            }
            for m in qs.select_related("producto", "usuario").order_by("creado")
        ]

    cobros = []
    qs = (
        Cobro.objects.filter(fecha=fecha)
        .select_related("usuario")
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
                "lineas": lineas,
            }
        )

    return {
        "fecha": fecha.isoformat(),
        "entradas": simple(Entrada.objects.filter(fecha=fecha)),
        "gastos": simple(Gasto.objects.filter(fecha=fecha)),
        "cobros": cobros,
    }

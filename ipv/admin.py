from django.contrib import admin

from .models import (
    CierreTurno, Cobro, Entrada, Gasto, LineaPedidoPendiente, PedidoPendiente, Producto, Venta, VoucherAcceso,
)


@admin.register(Producto)
class ProductoAdmin(admin.ModelAdmin):
    list_display = ("nombre", "unidad", "precio", "orden", "activo")
    list_editable = ("precio", "orden", "activo")


@admin.register(Entrada)
class EntradaAdmin(admin.ModelAdmin):
    list_display = ("fecha", "producto", "cantidad", "nota", "usuario")
    list_filter = ("fecha", "producto")


@admin.register(Gasto)
class GastoAdmin(admin.ModelAdmin):
    list_display = ("fecha", "categoria", "producto", "cantidad", "nota", "usuario")
    list_filter = ("fecha", "categoria", "producto")


class VentaInline(admin.TabularInline):
    model = Venta
    extra = 0


class LineaPedidoPendienteInline(admin.TabularInline):
    model = LineaPedidoPendiente
    extra = 0


@admin.register(PedidoPendiente)
class PedidoPendienteAdmin(admin.ModelAdmin):
    list_display = ("id", "nombre_cliente", "fecha", "usuario", "creado")
    list_filter = ("fecha",)
    search_fields = ("nombre_cliente",)
    inlines = [LineaPedidoPendienteInline]


@admin.register(Cobro)
class CobroAdmin(admin.ModelAdmin):
    list_display = ("id", "fecha", "forma_pago", "pedido_pendiente", "usuario", "creado")
    list_filter = ("fecha", "forma_pago")
    inlines = [VentaInline]


@admin.register(CierreTurno)
class CierreTurnoAdmin(admin.ModelAdmin):
    list_display = ("fecha", "usuario", "efectivo_esperado", "efectivo_contado", "diferencia", "creado")
    list_filter = ("fecha", "usuario")
    readonly_fields = ("fecha", "usuario", "efectivo_esperado", "efectivo_contado", "transferencia", "total_ventas", "diferencia", "creado")


@admin.register(VoucherAcceso)
class VoucherAccesoAdmin(admin.ModelAdmin):
    list_display = ("codigo", "cargado_en", "cargado_por", "consumido_en", "consumido_por")
    list_filter = ("consumido_en",)
    search_fields = ("codigo",)
    readonly_fields = ("codigo", "cargado_en", "cargado_por", "consumido_en", "consumido_por")

from decimal import Decimal

from django.conf import settings
from django.db import models
from django.utils import timezone


class Producto(models.Model):
    nombre = models.CharField(max_length=80)
    unidad = models.CharField("Unidad de medida", max_length=20, default="Unidad")
    precio = models.DecimalField("Precio unitario (CUP)", max_digits=10, decimal_places=2)
    foto = models.ImageField(upload_to="productos/", blank=True, null=True)
    orden = models.PositiveIntegerField(default=0)
    activo = models.BooleanField(default=True)

    class Meta:
        ordering = ["orden", "id"]

    def __str__(self):
        return self.nombre


class MovimientoBase(models.Model):
    """Campos comunes de entradas y gastos."""

    producto = models.ForeignKey(Producto, on_delete=models.PROTECT, related_name="%(class)ss")
    fecha = models.DateField(default=timezone.localdate, db_index=True)
    cantidad = models.PositiveIntegerField()
    nota = models.CharField(max_length=120, blank=True)
    usuario = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    creado = models.DateTimeField(auto_now_add=True)

    class Meta:
        abstract = True
        ordering = ["-creado"]

    def __str__(self):
        return f"{self.fecha} · {self.producto} x{self.cantidad}"


class Entrada(MovimientoBase):
    """Mercancía que entra al punto de venta."""

    cantidad_pan_consumido = models.PositiveIntegerField(default=0)


class Gasto(MovimientoBase):
    """Producto consumido como cuenta casa: descuenta existencia pero no se cobra."""

    CUENTA_CASA = "cuenta_casa"
    ADMINISTRATIVO = "administrativo"
    VENTA_TERCEROS_FACTURA = "venta_terceros_factura"
    CATEGORIAS_GASTO = [
        (CUENTA_CASA, "Cuenta casa"),
        (ADMINISTRATIVO, "Gasto administrativo"),
        (VENTA_TERCEROS_FACTURA, "Venta a terceros / por factura"),
    ]

    categoria = models.CharField(
        "Tipo de gasto", max_length=30, choices=CATEGORIAS_GASTO, default=CUENTA_CASA
    )
    autorizado_por = models.CharField("Persona que autoriza", max_length=120, blank=True)


class PedidoPendiente(models.Model):
    """Productos entregados al cliente y aún no pagados."""

    nombre_cliente = models.CharField(max_length=120)
    fecha = models.DateField(default=timezone.localdate, db_index=True)
    usuario = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    creado = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["creado"]

    @property
    def total(self):
        return sum((linea.importe for linea in self.lineas.all()), Decimal("0"))

    def __str__(self):
        return f"Pedido pendiente {self.pk} · {self.nombre_cliente}"


class LineaPedidoPendiente(models.Model):
    pedido = models.ForeignKey(PedidoPendiente, on_delete=models.CASCADE, related_name="lineas")
    producto = models.ForeignKey(Producto, on_delete=models.PROTECT, related_name="+")
    cantidad = models.PositiveIntegerField()
    precio_unitario = models.DecimalField(max_digits=10, decimal_places=2)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["pedido", "producto"], name="ipv_pedido_producto_unico")
        ]

    @property
    def importe(self):
        return self.cantidad * self.precio_unitario


class Cobro(models.Model):
    """Un cobro al cliente: puede incluir varios productos y una sola forma de pago."""

    EFECTIVO = "efectivo"
    TRANSFERENCIA = "transferencia"
    FORMAS_PAGO = [(EFECTIVO, "Efectivo"), (TRANSFERENCIA, "Transferencia")]

    fecha = models.DateField(default=timezone.localdate, db_index=True)
    forma_pago = models.CharField(max_length=15, choices=FORMAS_PAGO, default=EFECTIVO)
    foto_transferencia = models.ImageField(upload_to="transferencias/%Y/%m/", blank=True, null=True)
    transferencia_autorizada_por = models.CharField(max_length=120, blank=True)
    transferencia_realizada_por = models.CharField(max_length=120, blank=True)
    pedido_pendiente = models.OneToOneField(
        PedidoPendiente, null=True, blank=True, on_delete=models.SET_NULL, related_name="cobro"
    )
    usuario = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    creado = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-creado"]

    def __str__(self):
        return f"Cobro {self.pk} · {self.fecha} · {self.get_forma_pago_display()}"

    @property
    def total(self):
        return sum((l.importe for l in self.lineas.all()), Decimal("0"))


class Venta(models.Model):
    """Línea de un cobro. Guarda el precio del momento para no alterar días anteriores."""

    cobro = models.ForeignKey(Cobro, on_delete=models.CASCADE, related_name="lineas")
    producto = models.ForeignKey(Producto, on_delete=models.PROTECT, related_name="ventas")
    cantidad = models.PositiveIntegerField()
    precio_unitario = models.DecimalField(max_digits=10, decimal_places=2)
    descuenta_inventario = models.BooleanField(default=True)

    def __str__(self):
        return f"{self.producto} x{self.cantidad}"

    @property
    def importe(self):
        return self.cantidad * self.precio_unitario


class CierreTurno(models.Model):
    """Cuadre diario de caja realizado por la dependienta."""

    fecha = models.DateField(unique=True, default=timezone.localdate)
    efectivo_esperado = models.DecimalField(max_digits=14, decimal_places=2)
    efectivo_contado = models.DecimalField(max_digits=14, decimal_places=2)
    transferencia = models.DecimalField(max_digits=14, decimal_places=2)
    total_ventas = models.DecimalField(max_digits=14, decimal_places=2)
    diferencia = models.DecimalField(max_digits=14, decimal_places=2)
    usuario = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    creado = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-fecha"]

    def __str__(self):
        return f"Cierre {self.fecha} · {self.usuario or 'sin usuario'}"


class FolioIPVMensual(models.Model):
    mes = models.DateField(unique=True, editable=False)
    ultimo_consecutivo = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ["mes"]


class Turno(models.Model):
    """Turno compartido de una fecha, abierto y cerrado por el usuario económico."""

    fecha = models.DateField(db_index=True)
    abierto_en = models.DateTimeField(default=timezone.now)
    folio_ipv = models.CharField(max_length=20, blank=True, null=True, unique=True, editable=False)
    abierto_por = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="turnos_abiertos"
    )
    cerrado_en = models.DateTimeField(null=True, blank=True)
    cerrado_por = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="turnos_cerrados"
    )

    class Meta:
        ordering = ["-abierto_en"]
        constraints = [
            models.UniqueConstraint(
                fields=["fecha"],
                condition=models.Q(cerrado_en__isnull=True),
                name="ipv_un_turno_abierto_por_fecha",
            )
        ]

    @property
    def abierto(self):
        return self.cerrado_en is None

    def __str__(self):
        return f"Turno {self.fecha} · {'abierto' if self.abierto else 'cerrado'}"


class VoucherAcceso(models.Model):
    """Código precargado para entregar acceso a internet y su consumo."""

    codigo = models.CharField(max_length=100, unique=True)
    cargado_en = models.DateTimeField(auto_now_add=True)
    cargado_por = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    consumido_en = models.DateTimeField(null=True, blank=True, db_index=True)
    consumido_por = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["codigo"]

    def __str__(self):
        return f"{self.codigo} · {'consumido' if self.consumido_en else 'disponible'}"

import json
import csv
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from functools import wraps
from io import BytesIO, StringIO
from uuid import uuid4

from django.contrib.auth.models import Group, User
from django.contrib.auth.password_validation import validate_password
from django.contrib.auth.views import redirect_to_login
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.files.base import ContentFile
from django.db import IntegrityError, transaction
from django.db.models import Count, DecimalField, ExpressionWrapper, F, Max, Sum
from django.http import HttpResponse, HttpResponseForbidden, JsonResponse
from django.shortcuts import get_object_or_404, render
from django.utils import timezone
from django.views.decorators.http import require_GET, require_POST
from PIL import Image, ImageOps, UnidentifiedImageError

from .models import (
    Cobro, Entrada, FolioIPVMensual, Gasto, LineaPedidoPendiente, PedidoPendiente, Producto,
    Turno, Venta, VoucherAcceso,
)
from .services import disponible, es_variante_pan, ipv_del_dia, movimientos_del_dia, producto_pan_base

DEPENDIENTA = "dependienta"
ECONOMICO = "economico"
PRESIDENCIA = "presidencia"
SECRETARIA = "secretaria"
ROLES_USUARIO = {
    DEPENDIENTA: "Dependienta",
    ECONOMICO: "Economico",
    PRESIDENCIA: "Presidencia",
    SECRETARIA: "Secretaria",
}
MAX_FOTO_BYTES = 25 * 1024 * 1024


class ErrorUsuario(Exception):
    """Error de validación que se muestra tal cual al usuario."""


# ---------------------------------------------------------------- roles
def rol_de(user):
    if user.is_superuser or user.groups.filter(name="Economico").exists():
        return ECONOMICO
    if user.groups.filter(name="Presidencia").exists():
        return PRESIDENCIA
    if user.groups.filter(name="Dependienta").exists():
        return DEPENDIENTA
    if user.groups.filter(name="Secretaria").exists():
        return SECRETARIA
    return None


def requiere_rol(*roles, api=False):
    def deco(vista):
        @wraps(vista)
        def interna(request, *args, **kwargs):
            if not request.user.is_authenticated:
                if api:
                    return JsonResponse({"ok": False, "error": "Sesión expirada. Inicia sesión de nuevo."}, status=401)
                return redirect_to_login(request.get_full_path())
            rol = rol_de(request.user)
            if rol is None or (roles and rol not in roles):
                if api:
                    return JsonResponse({"ok": False, "error": "No tienes permiso para esta acción."}, status=403)
                return HttpResponseForbidden(
                    "Tu usuario no tiene un rol asignado. Pide al administrador que lo configure."
                )
            request.rol = rol
            try:
                return vista(request, *args, **kwargs)
            except ErrorUsuario as e:
                return JsonResponse({"ok": False, "error": str(e)}, status=400)

        return interna

    return deco


# ---------------------------------------------------------------- utilidades
def fecha_de(valor):
    try:
        return date.fromisoformat(valor)
    except (TypeError, ValueError):
        return None


def fecha_consulta(request):
    hoy = timezone.localdate()
    f = (
        fecha_de(request.GET.get("fecha"))
        or fecha_de(request.session.get("fecha_turno"))
        or hoy
    )
    f = min(f, hoy)
    request.session["fecha_turno"] = f.isoformat()
    return f


def ipv_para_rol(fecha, rol):
    ipv = ipv_del_dia(fecha)
    if rol != DEPENDIENTA:
        return ipv
    campos_producto = ("id", "nombre", "unidad", "foto", "final", "precio_actual")
    ipv["filas"] = [{campo: fila[campo] for campo in campos_producto} for fila in ipv["filas"]]
    campos_totales = (
        "importe", "efectivo", "transferencia", "unidades_vendidas", "unidades_entradas",
        "unidades_pendientes", "importe_pendiente", "porcentaje_vendido_entradas", "agotados", "productos",
    )
    ipv["totales"] = {campo: ipv["totales"][campo] for campo in campos_totales}
    return ipv


def fecha_registro(request, bloquear_turno=False):
    """Valida la fecha activa y que la económica haya abierto el turno compartido."""
    fecha = fecha_activa(request)
    turnos = Turno.objects.filter(fecha=fecha, cerrado_en__isnull=True).order_by("-abierto_en")
    if bloquear_turno:
        turnos = turnos.select_for_update()
    if turnos.first() is None:
        raise ErrorUsuario("No hay un turno abierto para esta fecha. La económica debe abrirlo.")
    return fecha


def fecha_activa(request):
    hoy = timezone.localdate()
    fecha = (
        fecha_de(request.POST.get("fecha"))
        or fecha_de(request.session.get("fecha_turno"))
        or hoy
    )
    if fecha > hoy:
        raise ErrorUsuario("No se puede registrar en una fecha futura.")
    return fecha


def resumen_turno(fecha):
    turno = (
        Turno.objects.filter(fecha=fecha)
        .select_related("abierto_por", "cerrado_por")
        .order_by("-abierto_en")
        .first()
    )
    if not turno:
        return {
            "id": None, "folio_ipv": None, "fecha": fecha.isoformat(), "abierto": False, "cerrado": False,
            "abierto_en": "", "abierto_por": "", "cerrado_en": "", "cerrado_por": "",
            "entradas": {"registros": 0, "unidades": 0},
            "gastos": {"registros": 0, "unidades": 0},
            "ventas": {"registros": 0, "unidades": 0, "importe": 0, "efectivo": 0, "transferencia": 0},
        }

    fin = turno.cerrado_en or timezone.now()
    rango = {"fecha": fecha, "creado__gte": turno.abierto_en, "creado__lte": fin}
    entradas = Entrada.objects.filter(**rango)
    gastos = Gasto.objects.filter(**rango)
    ventas = Venta.objects.filter(cobro__fecha=fecha, cobro__creado__gte=turno.abierto_en, cobro__creado__lte=fin)
    importe_expr = ExpressionWrapper(
        F("cantidad") * F("precio_unitario"),
        output_field=DecimalField(max_digits=14, decimal_places=2),
    )
    por_pago = {
        fila["cobro__forma_pago"]: fila
        for fila in ventas.values("cobro__forma_pago")
        .annotate(importe=Sum(importe_expr), unidades=Sum("cantidad"))
    }
    efectivo = por_pago.get(Cobro.EFECTIVO, {})
    transferencia = por_pago.get(Cobro.TRANSFERENCIA, {})
    importe_efectivo = efectivo.get("importe") or Decimal("0")
    importe_transferencia = transferencia.get("importe") or Decimal("0")
    return {
        "id": turno.id,
        "folio_ipv": turno.folio_ipv,
        "fecha": turno.fecha.isoformat(),
        "abierto": turno.abierto,
        "cerrado": not turno.abierto,
        "abierto_en": timezone.localtime(turno.abierto_en).strftime("%d/%m/%Y %H:%M"),
        "abierto_por": turno.abierto_por.get_username() if turno.abierto_por else "",
        "cerrado_en": timezone.localtime(turno.cerrado_en).strftime("%d/%m/%Y %H:%M") if turno.cerrado_en else "",
        "cerrado_por": turno.cerrado_por.get_username() if turno.cerrado_por else "",
        "entradas": {
            "registros": entradas.count(),
            "unidades": entradas.aggregate(total=Sum("cantidad"))["total"] or 0,
        },
        "gastos": {
            "registros": gastos.count(),
            "unidades": gastos.aggregate(total=Sum("cantidad"))["total"] or 0,
        },
        "ventas": {
            "registros": Cobro.objects.filter(fecha=fecha, creado__gte=turno.abierto_en, creado__lte=fin).count(),
            "unidades": ventas.aggregate(total=Sum("cantidad"))["total"] or 0,
            "importe": float(importe_efectivo + importe_transferencia),
            "efectivo": float(importe_efectivo),
            "transferencia": float(importe_transferencia),
        },
    }


def siguiente_folio_ipv(fecha):
    mes = fecha.replace(day=1)
    contador, _ = FolioIPVMensual.objects.get_or_create(mes=mes)
    contador = FolioIPVMensual.objects.select_for_update().get(pk=contador.pk)
    contador.ultimo_consecutivo += 1
    contador.save(update_fields=("ultimo_consecutivo",))
    return f"{fecha:%y-%m}-{contador.ultimo_consecutivo:02d}"


@require_POST
@requiere_rol(ECONOMICO, api=True)
def abrir_turno(request):
    fecha = fecha_activa(request)
    if Turno.objects.filter(fecha=fecha, cerrado_en__isnull=True).exists():
        raise ErrorUsuario("Ya hay un turno abierto para esta fecha.")
    try:
        with transaction.atomic():
            turno = Turno.objects.create(fecha=fecha, abierto_por=request.user)
    except IntegrityError:
        if Turno.objects.filter(fecha=fecha, cerrado_en__isnull=True).exists():
            raise ErrorUsuario("Ya hay un turno abierto para esta fecha.")
        raise
    return JsonResponse({"ok": True, "mensaje": f"Turno del {fecha:%d/%m/%Y} abierto.", "turno": resumen_turno(fecha)})


@require_POST
@requiere_rol(ECONOMICO, api=True)
def cerrar_turno(request):
    fecha = fecha_activa(request)
    with transaction.atomic():
        turno = (
            Turno.objects.select_for_update()
            .filter(fecha=fecha, cerrado_en__isnull=True)
            .order_by("-abierto_en")
            .first()
        )
        if turno is None:
            raise ErrorUsuario("No hay un turno abierto para esta fecha.")
        turno.cerrado_en = timezone.now()
        turno.cerrado_por = request.user
        turno.folio_ipv = siguiente_folio_ipv(turno.fecha)
        turno.save(update_fields=("cerrado_en", "cerrado_por", "folio_ipv"))
    return JsonResponse({"ok": True, "mensaje": f"Turno del {fecha:%d/%m/%Y} cerrado.", "turno": resumen_turno(fecha)})


def entero_positivo(valor, campo="La cantidad"):
    try:
        n = int(str(valor).strip())
    except (TypeError, ValueError):
        raise ErrorUsuario(f"{campo} debe ser un número entero.")
    if n <= 0:
        raise ErrorUsuario(f"{campo} debe ser mayor que cero.")
    return n


def obtener_producto(pk):
    try:
        return Producto.objects.get(pk=int(pk), activo=True)
    except (TypeError, ValueError, Producto.DoesNotExist):
        raise ErrorUsuario("Producto no válido.")


def precio_valido(valor):
    try:
        p = Decimal(str(valor).strip().replace(",", "."))
    except (InvalidOperation, AttributeError):
        raise ErrorUsuario("El precio no es válido.")
    if p < 0 or p > Decimal("99999999"):
        raise ErrorUsuario("El precio no es válido.")
    return p.quantize(Decimal("0.01"))


def procesar_imagen(archivo, max_lado=1280, calidad=80):
    """Valida la imagen, corrige la orientación del celular y la reduce a JPEG."""
    if archivo.size > MAX_FOTO_BYTES:
        raise ErrorUsuario("La foto es demasiado grande (máximo 25 MB).")
    try:
        img = Image.open(archivo)
        img = ImageOps.exif_transpose(img)
        img.thumbnail((max_lado, max_lado))
        if img.mode != "RGB":
            img = img.convert("RGB")
        buf = BytesIO()
        img.save(buf, "JPEG", quality=calidad, optimize=True)
    except (UnidentifiedImageError, OSError, ValueError):
        raise ErrorUsuario("El archivo no es una imagen válida.")
    return ContentFile(buf.getvalue(), name=f"{uuid4().hex}.jpg")


def producto_json(p):
    return {"id": p.id, "nombre": p.nombre, "unidad": p.unidad, "precio": float(p.precio), "foto": p.foto.url if p.foto else ""}


# ---------------------------------------------------------------- páginas y consultas
@requiere_rol()
def ipv_view(request):
    fecha = fecha_consulta(request)
    if request.rol == SECRETARIA:
        transferencias = (
            Cobro.objects.filter(fecha=fecha, forma_pago=Cobro.TRANSFERENCIA)
            .select_related("usuario", "pedido_pendiente")
            .prefetch_related("lineas__producto")
            .order_by("creado")
        )
        return render(request, "ipv/secretaria.html", {
            "rol_texto": "Secretaría",
            "hoy": timezone.localdate().isoformat(),
            "fecha": fecha.isoformat(),
            "transferencias": transferencias,
        })
    contexto = {
        "rol": request.rol,
        "rol_texto": {
            ECONOMICO: "Económico",
            DEPENDIENTA: "Dependienta",
            PRESIDENCIA: "Presidencia",
            SECRETARIA: "Secretaría",
        }[request.rol],
        "hoy": timezone.localdate().isoformat(),
        "ipv": ipv_para_rol(fecha, request.rol),
        "turno": resumen_turno(fecha),
    }
    return render(request, "ipv/ipv.html", contexto)


@require_GET
@requiere_rol(ECONOMICO, DEPENDIENTA, PRESIDENCIA, api=True)
def api_ipv(request):
    fecha = fecha_consulta(request)
    return JsonResponse({"ok": True, "ipv": ipv_para_rol(fecha, request.rol), "turno": resumen_turno(fecha)})


@require_GET
@requiere_rol(ECONOMICO, DEPENDIENTA, PRESIDENCIA, api=True)
def api_movimientos(request):
    fecha = fecha_consulta(request)
    datos = movimientos_del_dia(fecha)
    if request.rol == DEPENDIENTA:
        datos["entradas"] = []
        datos["gastos"] = []
        vouchers = VoucherAcceso.objects.filter(
            consumido_en__date=fecha
        ).select_related("consumido_por").order_by("consumido_en")
        datos["vouchers"] = [
            {
                "id": voucher.pk,
                "codigo": voucher.codigo,
                "hora": timezone.localtime(voucher.consumido_en).strftime("%H:%M"),
            }
            for voucher in vouchers
        ]
    datos["puede_eliminar"] = request.rol == ECONOMICO
    return JsonResponse({"ok": True, "movimientos": datos})


@require_GET
@requiere_rol(DEPENDIENTA, api=True)
def voucher_disponible(request):
    voucher = VoucherAcceso.objects.filter(consumido_en__isnull=True).order_by("id").first()
    if not voucher:
        return JsonResponse({"ok": True, "voucher": None})
    return JsonResponse({"ok": True, "voucher": {"id": voucher.pk, "codigo": voucher.codigo}})


@require_POST
@requiere_rol(DEPENDIENTA, api=True)
def consumir_voucher(request):
    try:
        voucher_id = int(request.POST.get("id", ""))
    except (TypeError, ValueError):
        raise ErrorUsuario("Selecciona un voucher válido.")

    ahora = timezone.now()
    actualizados = VoucherAcceso.objects.filter(
        pk=voucher_id, consumido_en__isnull=True
    ).update(consumido_en=ahora, consumido_por=request.user)
    if not actualizados:
        return JsonResponse(
            {"ok": False, "error": "Este voucher ya fue consumido o no está disponible. Actualiza la lista."},
            status=409,
        )
    voucher = VoucherAcceso.objects.get(pk=voucher_id)
    return JsonResponse({
        "ok": True,
        "mensaje": "Voucher consumido y entregado al cliente.",
        "voucher": {
            "id": voucher.pk,
            "codigo": voucher.codigo,
            "hora": timezone.localtime(ahora).strftime("%H:%M"),
        },
    })


@require_POST
@requiere_rol(ECONOMICO, PRESIDENCIA, api=True)
def importar_vouchers(request):
    archivo = request.FILES.get("archivo")
    if not archivo:
        raise ErrorUsuario("Selecciona un archivo CSV.")
    if archivo.size > 5 * 1024 * 1024:
        raise ErrorUsuario("El archivo CSV no puede superar 5 MB.")
    try:
        contenido = archivo.read().decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ErrorUsuario("El CSV debe estar guardado como texto UTF-8.")

    codigos = []
    vistos = set()
    try:
        lector = csv.reader(StringIO(contenido))
        primera_fila = True
        for numero_fila, fila in enumerate(lector, start=1):
            if numero_fila < 8:
                continue
            if not fila or not any(celda.strip() for celda in fila):
                continue
            if primera_fila and len(fila) == 1 and fila[0].strip().lower() in {"codigo", "código", "code", "voucher"}:
                primera_fila = False
                continue
            primera_fila = False
            if len(fila) != 1:
                raise ErrorUsuario(f"La fila {numero_fila} debe tener una sola columna con el código.")
            codigo = fila[0].strip()
            if not codigo:
                continue
            if len(codigo) > 100:
                raise ErrorUsuario(f"El código de la fila {numero_fila} supera 100 caracteres.")
            if codigo in vistos:
                raise ErrorUsuario(f"El código de la fila {numero_fila} está repetido en el archivo.")
            vistos.add(codigo)
            codigos.append(codigo)
            if len(codigos) > 10000:
                raise ErrorUsuario("El archivo no puede contener más de 10 000 códigos.")
    except csv.Error:
        raise ErrorUsuario("No se pudo leer el archivo CSV.")

    if not codigos:
        raise ErrorUsuario("El archivo no contiene códigos para importar.")

    existentes = set(VoucherAcceso.objects.filter(codigo__in=codigos).values_list("codigo", flat=True))
    nuevos = [codigo for codigo in codigos if codigo not in existentes]
    try:
        with transaction.atomic():
            VoucherAcceso.objects.bulk_create([
                VoucherAcceso(codigo=codigo, cargado_por=request.user) for codigo in nuevos
            ])
    except IntegrityError:
        raise ErrorUsuario("Uno o más códigos ya fueron importados. Vuelve a cargar el archivo actualizado.")
    return JsonResponse({
        "ok": True,
        "mensaje": f"Se importaron {len(nuevos)} vouchers; {len(existentes)} ya existían.",
        "importados": len(nuevos),
        "existentes": len(existentes),
    })


# ---------------------------------------------------------------- registro
def _registrar_simple(request, modelo, es_gasto):
    with transaction.atomic():
        fecha = fecha_registro(request, bloquear_turno=True)
        producto = obtener_producto(request.POST.get("producto"))
        cantidad = entero_positivo(request.POST.get("cantidad"))
        nota = request.POST.get("nota", "").strip()[:120]
        autorizado_por = ""
        categoria = Gasto.CUENTA_CASA
        cantidad_pan_consumido = 0
        if es_gasto:
            categoria = request.POST.get("categoria", Gasto.CUENTA_CASA).strip()
            categorias_validas = {valor for valor, _ in Gasto.CATEGORIAS_GASTO}
            if categoria not in categorias_validas:
                raise ErrorUsuario("Selecciona un tipo de gasto válido.")
            autorizado_por = request.POST.get("autorizado_por", "").strip()
            if not autorizado_por:
                raise ErrorUsuario("Escribe el nombre de la persona que autoriza el gasto.")
            if len(autorizado_por) > Gasto._meta.get_field("autorizado_por").max_length:
                raise ErrorUsuario("El nombre de quien autoriza no puede superar 120 caracteres.")
            disp = disponible(producto, fecha)
            if cantidad > disp:
                raise ErrorUsuario(f"Solo hay {disp} de {producto.nombre} disponibles.")
        elif modelo is Entrada and es_variante_pan(producto):
            pan = producto_pan_base()
            if pan is None:
                raise ErrorUsuario("No existe el producto Pan para preparar esta variante.")
            disp = disponible(pan, fecha)
            if cantidad > disp:
                raise ErrorUsuario(f"Solo quedan {disp} panes simples para preparar {producto.nombre}.")
            cantidad_pan_consumido = cantidad
        campos = {"producto": producto, "fecha": fecha, "cantidad": cantidad, "nota": nota, "usuario": request.user}
        if es_gasto:
            campos["autorizado_por"] = autorizado_por
            campos["categoria"] = categoria
        elif modelo is Entrada:
            campos["cantidad_pan_consumido"] = cantidad_pan_consumido
        modelo.objects.create(**campos)
    verbo = "Gasto" if es_gasto else "Entrada"
    return JsonResponse({"ok": True, "mensaje": f"{verbo} registrado: {cantidad} x {producto.nombre}"})


@require_POST
@requiere_rol(ECONOMICO, api=True)
def registrar_entrada(request):
    return _registrar_simple(request, Entrada, es_gasto=False)


@require_POST
@requiere_rol(ECONOMICO, api=True)
def registrar_gasto(request):
    return _registrar_simple(request, Gasto, es_gasto=True)


@require_POST
@requiere_rol(ECONOMICO, DEPENDIENTA, api=True)
def registrar_venta(request):
    fecha = fecha_registro(request)
    es_pendiente = request.POST.get("pendiente") == "1"
    forma = request.POST.get("forma_pago")
    nombre_cliente = request.POST.get("nombre_cliente", "").strip()
    if es_pendiente:
        if not nombre_cliente:
            raise ErrorUsuario("Escribe el nombre de la persona que se lleva el pedido.")
        if len(nombre_cliente) > 120:
            raise ErrorUsuario("El nombre no puede superar 120 caracteres.")
    elif forma not in (Cobro.EFECTIVO, Cobro.TRANSFERENCIA):
        raise ErrorUsuario("Selecciona la forma de pago.")
    transferencia_autorizada_por = ""
    transferencia_realizada_por = ""
    if not es_pendiente and forma == Cobro.TRANSFERENCIA:
        transferencia_autorizada_por = request.POST.get("transferencia_autorizada_por", "").strip()
        transferencia_realizada_por = request.POST.get("transferencia_realizada_por", "").strip()
        if not transferencia_autorizada_por:
            raise ErrorUsuario("Escribe quién autorizó la transferencia.")
        if not transferencia_realizada_por:
            raise ErrorUsuario("Escribe quién realizó la transferencia.")
        if len(transferencia_autorizada_por) > 120 or len(transferencia_realizada_por) > 120:
            raise ErrorUsuario("Los nombres de la transferencia no pueden superar 120 caracteres.")

    try:
        crudas = json.loads(request.POST.get("lineas", "[]"))
    except json.JSONDecodeError:
        raise ErrorUsuario("Las líneas de la venta no son válidas.")

    pedidas = {}
    for linea in crudas:
        producto = obtener_producto(linea.get("producto"))
        pedidas[producto.id] = (producto, pedidas.get(producto.id, (producto, 0))[1] + entero_positivo(linea.get("cantidad")))
    if not pedidas:
        raise ErrorUsuario("Agrega al menos un producto a la venta.")

    if es_pendiente:
        with transaction.atomic():
            fecha = fecha_registro(request, bloquear_turno=True)
            for producto, cantidad in pedidas.values():
                disp = disponible(producto, fecha)
                if cantidad > disp:
                    raise ErrorUsuario(f"Solo hay {disp} de {producto.nombre} disponibles.")
            pedido = PedidoPendiente.objects.create(
                nombre_cliente=nombre_cliente, fecha=fecha, usuario=request.user,
            )
            LineaPedidoPendiente.objects.bulk_create([
                LineaPedidoPendiente(
                    pedido=pedido, producto=producto, cantidad=cantidad, precio_unitario=producto.precio,
                )
                for producto, cantidad in pedidas.values()
            ])
        return JsonResponse({
            "ok": True,
            "mensaje": f"Pedido de {nombre_cliente} guardado como pendiente ({pedido.total} CUP).",
        })

    for producto, cantidad in pedidas.values():
        disp = disponible(producto, fecha)
        if cantidad > disp:
            raise ErrorUsuario(f"Solo hay {disp} de {producto.nombre} disponibles.")

    foto = None
    archivo = request.FILES.get("foto")
    if forma == Cobro.TRANSFERENCIA and archivo:
        foto = procesar_imagen(archivo)

    with transaction.atomic():
        fecha = fecha_registro(request, bloquear_turno=True)
        for producto, cantidad in pedidas.values():
            disp = disponible(producto, fecha)
            if cantidad > disp:
                raise ErrorUsuario(f"Solo hay {disp} de {producto.nombre} disponibles.")
        cobro = Cobro.objects.create(
            fecha=fecha,
            forma_pago=forma,
            usuario=request.user,
            foto_transferencia=foto,
            transferencia_autorizada_por=transferencia_autorizada_por,
            transferencia_realizada_por=transferencia_realizada_por,
        )
        Venta.objects.bulk_create(
            [Venta(cobro=cobro, producto=p, cantidad=c, precio_unitario=p.precio) for p, c in pedidas.values()]
        )
    total = cobro.total
    texto_total = int(total) if total == total.to_integral_value() else float(total)
    return JsonResponse({"ok": True, "mensaje": f"Venta registrada por {texto_total} CUP ({cobro.get_forma_pago_display()})"})


@require_GET
@requiere_rol(ECONOMICO, DEPENDIENTA, api=True)
def api_pedidos_pendientes(request):
    pedidos = (
        PedidoPendiente.objects.filter(cobro__isnull=True)
        .select_related("usuario")
        .prefetch_related("lineas__producto")
        .order_by("creado")
    )
    return JsonResponse({
        "ok": True,
        "pedidos": [
            {
                "id": pedido.pk,
                "nombre_cliente": pedido.nombre_cliente,
                "fecha": pedido.fecha.isoformat(),
                "hora": timezone.localtime(pedido.creado).strftime("%H:%M"),
                "usuario": pedido.usuario.get_username() if pedido.usuario else "",
                "total": float(pedido.total),
                "lineas": [
                    {
                        "producto": linea.producto.nombre,
                        "cantidad": linea.cantidad,
                        "precio": float(linea.precio_unitario),
                        "importe": float(linea.importe),
                    }
                    for linea in pedido.lineas.all()
                ],
            }
            for pedido in pedidos
        ],
    })


@require_POST
@requiere_rol(ECONOMICO, DEPENDIENTA, api=True)
def pagar_pedido_pendiente(request, pk):
    forma = request.POST.get("forma_pago")
    if forma not in (Cobro.EFECTIVO, Cobro.TRANSFERENCIA):
        raise ErrorUsuario("Selecciona la forma de pago.")
    transferencia_autorizada_por = ""
    transferencia_realizada_por = ""
    if forma == Cobro.TRANSFERENCIA:
        transferencia_autorizada_por = request.POST.get("transferencia_autorizada_por", "").strip()
        transferencia_realizada_por = request.POST.get("transferencia_realizada_por", "").strip()
        if not transferencia_autorizada_por:
            raise ErrorUsuario("Escribe quién autorizó la transferencia.")
        if not transferencia_realizada_por:
            raise ErrorUsuario("Escribe quién realizó la transferencia.")
        if len(transferencia_autorizada_por) > 120 or len(transferencia_realizada_por) > 120:
            raise ErrorUsuario("Los nombres de la transferencia no pueden superar 120 caracteres.")

    foto = None
    archivo = request.FILES.get("foto")
    if forma == Cobro.TRANSFERENCIA and archivo:
        foto = procesar_imagen(archivo)

    try:
        with transaction.atomic():
            fecha = fecha_registro(request, bloquear_turno=True)
            pedido = (
                PedidoPendiente.objects.select_for_update()
                .prefetch_related("lineas__producto")
                .filter(pk=pk)
                .first()
            )
            if pedido is None:
                raise ErrorUsuario("El pedido pendiente no existe o ya fue pagado.")
            if Cobro.objects.filter(pedido_pendiente=pedido).exists():
                raise ErrorUsuario("El pedido ya fue pagado.")
            cobro = Cobro.objects.create(
                fecha=fecha,
                forma_pago=forma,
                usuario=request.user,
                foto_transferencia=foto,
                transferencia_autorizada_por=transferencia_autorizada_por,
                transferencia_realizada_por=transferencia_realizada_por,
                pedido_pendiente=pedido,
            )
            Venta.objects.bulk_create([
                Venta(
                    cobro=cobro,
                    producto=linea.producto,
                    cantidad=linea.cantidad,
                    precio_unitario=linea.precio_unitario,
                    descuenta_inventario=False,
                )
                for linea in pedido.lineas.all()
            ])
    except IntegrityError:
        if Cobro.objects.filter(pedido_pendiente_id=pk).exists():
            raise ErrorUsuario("El pedido ya fue pagado.")
        raise

    total = cobro.total
    texto_total = int(total) if total == total.to_integral_value() else float(total)
    return JsonResponse({
        "ok": True,
        "mensaje": f"Pedido de {pedido.nombre_cliente} cobrado por {texto_total} CUP ({cobro.get_forma_pago_display()}).",
    })


@require_POST
@requiere_rol(ECONOMICO, api=True)
def eliminar_movimiento(request):
    tipo = request.POST.get("tipo")
    modelo = {"entrada": Entrada, "gasto": Gasto, "cobro": Cobro}.get(tipo)
    if modelo is None:
        raise ErrorUsuario("Tipo de movimiento no válido.")
    try:
        mov = modelo.objects.get(pk=int(request.POST.get("id")))
    except (TypeError, ValueError, modelo.DoesNotExist):
        raise ErrorUsuario("El movimiento ya no existe.")
    mov.delete()
    return JsonResponse({"ok": True, "mensaje": "Movimiento eliminado"})


@require_GET
@requiere_rol(ECONOMICO, PRESIDENCIA, api=True)
def api_reportes(request):
    """Reportes agregados y detalle de movimientos para económica y presidencia."""
    tipo = request.GET.get("tipo", "dia")
    hoy = timezone.localdate()
    fecha = fecha_de(request.GET.get("fecha")) or hoy
    fecha = min(fecha, hoy)
    if tipo == "dia":
        desde = hasta = fecha
    elif tipo == "mes":
        desde = fecha.replace(day=1)
        hasta = min((desde.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1), hoy)
    elif tipo == "ano":
        desde = fecha.replace(month=1, day=1)
        hasta = min(fecha.replace(month=12, day=31), hoy)
    elif tipo in ("producto", "recaudacion", "movimientos"):
        desde = fecha_de(request.GET.get("desde")) or fecha
        hasta = fecha_de(request.GET.get("hasta")) or fecha
        if desde > hoy or hasta > hoy or desde > hasta:
            raise ErrorUsuario("Selecciona un rango de fechas válido.")
    else:
        raise ErrorUsuario("Tipo de reporte no válido.")

    importe_expr = ExpressionWrapper(
        F("cantidad") * F("precio_unitario"),
        output_field=DecimalField(max_digits=14, decimal_places=2),
    )
    ventas = Venta.objects.filter(cobro__fecha__gte=desde, cobro__fecha__lte=hasta)

    if tipo in ("dia", "mes", "ano"):
        cobros = (
            ventas.values("cobro__fecha", "cobro__forma_pago")
            .annotate(importe=Sum(importe_expr), unidades=Sum("cantidad"))
            .order_by("cobro__fecha", "cobro__forma_pago")
        )
        por_periodo = {}
        for fila in cobros:
            fecha_fila = fila["cobro__fecha"]
            clave = fecha_fila.isoformat() if tipo == "dia" else fecha_fila.strftime("%Y-%m" if tipo == "mes" else "%Y")
            registro = por_periodo.setdefault(clave, {"periodo": clave, "efectivo": 0, "transferencia": 0, "importe": 0, "unidades": 0})
            registro[fila["cobro__forma_pago"]] = float(fila["importe"] or 0)
            registro["importe"] += float(fila["importe"] or 0)
            registro["unidades"] += fila["unidades"] or 0
        return JsonResponse({
            "ok": True, "tipo": tipo, "desde": desde.isoformat(), "hasta": hasta.isoformat(),
            "filas": list(por_periodo.values()),
            "totales": {
                "importe": sum(f["importe"] for f in por_periodo.values()),
                "unidades": sum(f["unidades"] for f in por_periodo.values()),
                "efectivo": sum(f["efectivo"] for f in por_periodo.values()),
                "transferencia": sum(f["transferencia"] for f in por_periodo.values()),
            },
        })

    if tipo == "producto":
        filas = (
            ventas.values("producto__nombre")
            .annotate(unidades=Sum("cantidad"), importe=Sum(importe_expr))
            .order_by("-importe", "producto__nombre")
        )
        return JsonResponse({
            "ok": True, "tipo": tipo, "desde": desde.isoformat(), "hasta": hasta.isoformat(),
            "filas": [
                {"producto": f["producto__nombre"], "unidades": f["unidades"], "importe": float(f["importe"] or 0)}
                for f in filas
            ],
        })

    if tipo == "recaudacion":
        filas = (
            ventas.values("cobro__fecha", "cobro__forma_pago")
            .annotate(importe=Sum(importe_expr), unidades=Sum("cantidad"))
            .order_by("cobro__fecha", "cobro__forma_pago")
        )
        return JsonResponse({
            "ok": True, "tipo": tipo, "desde": desde.isoformat(), "hasta": hasta.isoformat(),
            "filas": [
                {"fecha": f["cobro__fecha"].isoformat(), "forma_pago": f["cobro__forma_pago"],
                 "importe": float(f["importe"] or 0), "unidades": f["unidades"] or 0}
                for f in filas
            ],
        })

    entradas = Entrada.objects.filter(fecha__gte=desde, fecha__lte=hasta).select_related("producto", "usuario").order_by("creado")
    gastos = Gasto.objects.filter(fecha__gte=desde, fecha__lte=hasta).select_related("producto", "usuario").order_by("creado")
    importe_gasto_expr = ExpressionWrapper(
        F("cantidad") * F("producto__precio"),
        output_field=DecimalField(max_digits=14, decimal_places=2),
    )
    gastos_agrupados = {
        fila["categoria"]: fila
        for fila in gastos.order_by().values("categoria").annotate(
            registros=Count("id"),
            importe=Sum(importe_gasto_expr),
        )
    }
    gastos_por_tipo = [
        {
            "categoria": categoria,
            "tipo": etiqueta,
            "registros": gastos_agrupados.get(categoria, {}).get("registros", 0),
            "importe": float(gastos_agrupados.get(categoria, {}).get("importe") or 0),
        }
        for categoria, etiqueta in Gasto.CATEGORIAS_GASTO
    ]
    cobros = (
        Cobro.objects.filter(fecha__gte=desde, fecha__lte=hasta)
        .select_related("usuario", "pedido_pendiente")
        .prefetch_related("lineas__producto")
        .order_by("creado")
    )
    return JsonResponse({
        "ok": True, "tipo": tipo, "desde": desde.isoformat(), "hasta": hasta.isoformat(),
        "gastos_por_tipo": gastos_por_tipo,
        "entradas": [
            {"fecha": m.fecha.isoformat(), "hora": timezone.localtime(m.creado).strftime("%H:%M"),
             "producto": m.producto.nombre, "cantidad": m.cantidad, "nota": m.nota,
             "cantidad_pan_consumido": m.cantidad_pan_consumido,
             "usuario": m.usuario.get_username() if m.usuario else ""}
            for m in entradas
        ],
        "gastos": [
            {"fecha": m.fecha.isoformat(), "hora": timezone.localtime(m.creado).strftime("%H:%M"),
             "producto": m.producto.nombre, "cantidad": m.cantidad, "unidad": m.producto.unidad,
             "precio": float(m.producto.precio), "importe": float(m.cantidad * m.producto.precio),
             "categoria": m.categoria, "categoria_texto": m.get_categoria_display(),
             "nota": m.nota, "usuario": m.usuario.get_username() if m.usuario else "",
             "autorizado_por": m.autorizado_por}
            for m in gastos
        ],
        "cobros": [
            {"id": c.pk, "fecha": c.fecha.isoformat(), "hora": timezone.localtime(c.creado).strftime("%H:%M"),
             "forma_pago": c.forma_pago, "total": float(c.total),
             "foto": c.foto_transferencia.url if c.foto_transferencia else "",
             "transferencia_autorizada_por": c.transferencia_autorizada_por,
             "transferencia_realizada_por": c.transferencia_realizada_por,
             "pedido_pendiente": c.pedido_pendiente.nombre_cliente if c.pedido_pendiente_id else "",
             "lineas": [{"producto": l.producto.nombre, "cantidad": l.cantidad,
                         "precio": float(l.precio_unitario), "importe": float(l.importe)} for l in c.lineas.all()]}
            for c in cobros
        ],
    })


@require_GET
@requiere_rol(PRESIDENCIA, api=True)
def api_usuarios(request):
    usuarios = User.objects.prefetch_related("groups").order_by("username")
    filas = []
    for usuario in usuarios:
        grupos = [grupo.name for grupo in usuario.groups.all()]
        rol = "Administrador" if usuario.is_superuser else next(
            (clave for clave, grupo in ROLES_USUARIO.items() if grupo in grupos), ""
        )
        filas.append({
            "id": usuario.pk,
            "username": usuario.get_username(),
            "nombre": usuario.get_full_name(),
            "email": usuario.email,
            "rol": rol,
            "activo": usuario.is_active,
            "protegido": usuario.is_superuser,
            "actual": usuario.pk == request.user.pk,
        })
    return JsonResponse({"ok": True, "usuarios": filas})


@require_POST
@requiere_rol(PRESIDENCIA, api=True)
def gestionar_usuario(request):
    usuario_id = request.POST.get("id", "").strip()
    creando = not usuario_id
    if creando:
        usuario = User()
    else:
        try:
            usuario = User.objects.get(pk=int(usuario_id))
        except (TypeError, ValueError, User.DoesNotExist):
            raise ErrorUsuario("El usuario no existe.")
        if usuario.is_superuser:
            raise ErrorUsuario("Las cuentas de superusuario están protegidas.")

    username = request.POST.get("username", "").strip()
    if not username or len(username) > User._meta.get_field("username").max_length:
        raise ErrorUsuario("Escribe un nombre de usuario válido.")
    try:
        User._meta.get_field("username").run_validators(username)
    except DjangoValidationError as error:
        raise ErrorUsuario(" ".join(error.messages))
    if User.objects.filter(username__iexact=username).exclude(pk=usuario.pk).exists():
        raise ErrorUsuario("Ya existe un usuario con ese nombre.")

    nombre = request.POST.get("nombre", "").strip()[:150]
    email = request.POST.get("email", "").strip()[:254]
    try:
        User._meta.get_field("email").run_validators(email)
    except DjangoValidationError as error:
        raise ErrorUsuario(" ".join(error.messages))
    rol = request.POST.get("rol", "")
    if rol not in ROLES_USUARIO:
        raise ErrorUsuario("Selecciona un rol válido.")
    if usuario.pk == request.user.pk and rol_de(usuario) != rol:
        raise ErrorUsuario("No puedes cambiar tu propio rol.")
    activo_valor = request.POST.get("activo", "")
    if activo_valor not in ("0", "1"):
        raise ErrorUsuario("Selecciona si la cuenta está activa.")
    activo = activo_valor == "1"
    if usuario.pk == request.user.pk and not activo:
        raise ErrorUsuario("No puedes desactivar tu propia cuenta.")

    usuario.username = username
    usuario.first_name = nombre
    usuario.email = email
    password = request.POST.get("password", "")
    if creando and not password:
        raise ErrorUsuario("La contraseña es obligatoria para crear un usuario.")
    if password:
        try:
            validate_password(password, usuario)
        except DjangoValidationError as error:
            raise ErrorUsuario(" ".join(error.messages))

    usuario.is_active = activo
    try:
        with transaction.atomic():
            if password:
                usuario.set_password(password)
            usuario.save()
            grupo, _ = Group.objects.get_or_create(name=ROLES_USUARIO[rol])
            usuario.groups.set([grupo])
    except IntegrityError:
        raise ErrorUsuario("Ya existe un usuario con ese nombre.")
    return JsonResponse({
        "ok": True,
        "mensaje": "Usuario creado." if creando else "Usuario actualizado.",
    })


@require_GET
@requiere_rol(ECONOMICO, PRESIDENCIA, SECRETARIA, api=True)
def imprimir_comprobante(request, pk):
    cobros = Cobro.objects.select_related("pedido_pendiente").prefetch_related("lineas__producto")
    if request.rol == SECRETARIA:
        cobros = cobros.filter(forma_pago=Cobro.TRANSFERENCIA)
    cobro = get_object_or_404(cobros, pk=pk)
    if not cobro.foto_transferencia:
        raise ErrorUsuario("Este cobro no tiene una imagen de comprobante.")
    foto_url = request.build_absolute_uri("/" + cobro.foto_transferencia.url.lstrip("/"))
    return render(request, "ipv/comprobante_print.html", {"cobro": cobro, "foto_url": foto_url})


# ---------------------------------------------------------------- productos (económico)
@require_POST
@requiere_rol(ECONOMICO, api=True)
def nuevo_producto(request):
    nombre = request.POST.get("nombre", "").strip()
    if not nombre or len(nombre) > 80:
        raise ErrorUsuario("Escribe el nombre del producto (máximo 80 caracteres).")
    unidad = request.POST.get("unidad", "").strip()[:20] or "Unidad"
    precio = precio_valido(request.POST.get("precio"))
    foto = procesar_imagen(request.FILES["foto"]) if request.FILES.get("foto") else None
    orden = (Producto.objects.aggregate(m=Max("orden"))["m"] or 0) + 1
    p = Producto.objects.create(nombre=nombre, unidad=unidad, precio=precio, orden=orden, foto=foto)
    return JsonResponse({"ok": True, "mensaje": f"Producto creado: {p.nombre}", "producto": producto_json(p)})


@require_POST
@requiere_rol(ECONOMICO, api=True)
def editar_producto(request, pk):
    try:
        p = Producto.objects.get(pk=pk)
    except Producto.DoesNotExist:
        raise ErrorUsuario("El producto no existe.")

    cambios = []
    if "nombre" in request.POST:
        nombre = request.POST["nombre"].strip()
        if not nombre or len(nombre) > 80:
            raise ErrorUsuario("El nombre no puede estar vacío (máximo 80 caracteres).")
        p.nombre = nombre
        cambios.append("nombre")
    if "unidad" in request.POST:
        unidad = request.POST["unidad"].strip()[:20]
        if not unidad:
            raise ErrorUsuario("La unidad de medida no puede estar vacía.")
        p.unidad = unidad
        cambios.append("unidad")
    if "precio" in request.POST:
        p.precio = precio_valido(request.POST["precio"])
        cambios.append("precio")
    if request.FILES.get("foto"):
        nueva = procesar_imagen(request.FILES["foto"])
        if p.foto:
            p.foto.delete(save=False)
        p.foto = nueva
        cambios.append("foto")
    if request.POST.get("quitar_foto") == "1" and p.foto:
        p.foto.delete(save=False)
        p.foto = None
        cambios.append("foto")

    if not cambios:
        raise ErrorUsuario("No hay cambios que guardar.")
    p.save()
    mensaje = f"{p.nombre}: " + ", ".join(cambios) + " actualizado"
    if "precio" in cambios:
        mensaje = f"{p.nombre}: precio actualizado. Aplica a las ventas nuevas."
    return JsonResponse({"ok": True, "mensaje": mensaje, "producto": producto_json(p)})


# ---------------------------------------------------------------- exportación
@require_GET
@requiere_rol(ECONOMICO, DEPENDIENTA, PRESIDENCIA)
def exportar_excel(request):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    fecha = fecha_consulta(request)
    datos = ipv_del_dia(fecha)
    ultimo_cierre = Turno.objects.filter(fecha=fecha, folio_ipv__isnull=False).order_by("-cerrado_en").first()
    identificador = f" · ID del IPV: {ultimo_cierre.folio_ipv}" if ultimo_cierre else ""

    wb = Workbook()
    ws = wb.active
    ws.title = "IPV"
    ws.append([f"IPV Meriendas - {fecha.strftime('%d/%m/%Y')}{identificador}"])
    ws["A1"].font = Font(bold=True, size=14)
    ws.append([])
    cabecera = [
        "Producto", "U/M", "Cant. Inicial", "Entradas", "Cantidad total", "Gastos",
        "Pan usado en preparados", "Pedidos pendientes (unid.)", "Importe pendiente (CUP)",
        "Cant. Final", "Ventas (unid.)", "Precio Unit.", "Importe cobrado (CUP)",
    ]
    ws.append(cabecera)
    for c in range(1, len(cabecera) + 1):
        celda = ws.cell(row=3, column=c)
        celda.font = Font(bold=True, color="FFFFFF")
        celda.fill = PatternFill("solid", fgColor="1E3A8A")
        celda.alignment = Alignment(horizontal="center")

    primera = 4
    for i, f in enumerate(datos["filas"]):
        r = primera + i
        ws.append([
            f["nombre"], f["unidad"], f["inicial"], f["entradas"], f"=C{r}+D{r}-G{r}", f["gastos"],
            f["preparados"], f["pedidos_pendientes"], f["importe_pendiente"],
            f"=E{r}-F{r}-H{r}-K{r}", f["ventas"], f["precio"], f["importe"],
        ])
    ultima = primera + len(datos["filas"]) - 1
    total_row = ultima + 1
    ws.append([
        "TOTAL", "",
        *[f"=SUM({get_column_letter(c)}{primera}:{get_column_letter(c)}{ultima})" for c in range(3, 12)],
        "",
        f"=SUM(M{primera}:M{ultima})",
    ])
    for c in range(1, 14):
        ws.cell(row=total_row, column=c).font = Font(bold=True)

    ws.append([])
    ws.append(["Cobrado en efectivo"] + [""] * 11 + [datos["totales"]["efectivo"]])
    ws.append(["Cobrado por transferencia"] + [""] * 11 + [datos["totales"]["transferencia"]])

    for col, ancho in zip(
        "ABCDEFGHIJKLM", (28, 10, 14, 12, 16, 10, 20, 18, 22, 12, 14, 12, 18)
    ):
        ws.column_dimensions[col].width = ancho

    salida = BytesIO()
    wb.save(salida)
    respuesta = HttpResponse(
        salida.getvalue(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    respuesta["Content-Disposition"] = f'attachment; filename="IPV_{fecha.isoformat()}.xlsx"'
    return respuesta

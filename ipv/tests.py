import json
from datetime import timedelta
from io import BytesIO

from django.contrib.auth.models import Group, User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from PIL import Image

from .models import (
    CierreTurno, Cobro, Entrada, FolioIPVMensual, Gasto, LineaPedidoPendiente, PedidoPendiente, Producto,
    Turno, Venta,
    VoucherAcceso,
)
from .services import ipv_del_dia
import tempfile

MEDIA_TMP = tempfile.mkdtemp()


def imagen_falsa(nombre="foto.png"):
    buf = BytesIO()
    Image.new("RGB", (40, 30), "red").save(buf, "PNG")
    return SimpleUploadedFile(nombre, buf.getvalue(), content_type="image/png")


@override_settings(MEDIA_ROOT=MEDIA_TMP)
class IpvTests(TestCase):
    def setUp(self):
        dep, _ = Group.objects.get_or_create(name="Dependienta")
        eco, _ = Group.objects.get_or_create(name="Economico")
        presidencia, _ = Group.objects.get_or_create(name="Presidencia")
        self.dep = User.objects.create_user("dep", password="x")
        self.dep.groups.add(dep)
        self.eco = User.objects.create_user("eco", password="x")
        self.eco.groups.add(eco)
        self.pres = User.objects.create_user("pres", password="x")
        self.pres.groups.add(presidencia)
        self.pan = Producto.objects.create(nombre="Pan", unidad="Unidad", precio=45, orden=1)
        self.malta = Producto.objects.create(nombre="Vaso de malta", unidad="Vaso", precio=270, orden=2)
        self.hoy = timezone.localdate()
        self.ayer = self.hoy - timedelta(days=1)
        Turno.objects.create(fecha=self.hoy, abierto_por=self.eco)

    def post(self, nombre, datos):
        return self.client.post(reverse(nombre), datos)

    def fila(self, fecha, producto):
        return next(f for f in ipv_del_dia(fecha)["filas"] if f["id"] == producto.id)

    def test_cantidad_inicial_es_final_del_dia_anterior(self):
        Entrada.objects.create(producto=self.pan, fecha=self.ayer, cantidad=50)
        cobro = Cobro.objects.create(fecha=self.ayer)
        Venta.objects.create(cobro=cobro, producto=self.pan, cantidad=20, precio_unitario=45)
        f = self.fila(self.hoy, self.pan)
        self.assertEqual(f["inicial"], 30)
        self.assertEqual(f["existencia"], 30)
        self.client.force_login(self.eco)
        r = self.post("registrar_entrada", {"producto": self.pan.id, "cantidad": 10})
        self.assertEqual(r.status_code, 200)
        r = self.post("registrar_gasto", {
            "producto": self.pan.id, "cantidad": 5, "nota": "cuenta casa", "autorizado_por": "María Pérez",
        })
        self.assertEqual(r.status_code, 200)
        self.assertEqual(Gasto.objects.get().autorizado_por, "María Pérez")
        self.client.force_login(self.dep)
        r = self.post(
            "registrar_venta",
            {"forma_pago": "efectivo", "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 8}])},
        )
        self.assertEqual(r.status_code, 200)
        f = self.fila(self.hoy, self.pan)
        self.assertEqual((f["inicial"], f["entradas"], f["existencia"], f["gastos"], f["ventas"], f["final"]), (30, 10, 40, 5, 8, 27))
        self.assertEqual(f["importe"], 360)

    def test_preparar_variantes_descuenta_pan_y_venderlas_no_lo_descuenta_dos_veces(self):
        queso = Producto.objects.create(nombre="Pan con queso", unidad="Unidad", precio=200)
        jamon = Producto.objects.create(nombre="Pan con Jamón", unidad="Unidad", precio=220)
        jamon_queso = Producto.objects.create(nombre="Pan con jamón y queso", unidad="Unidad", precio=250)
        Entrada.objects.create(producto=self.pan, fecha=self.hoy, cantidad=10)
        self.client.force_login(self.eco)

        for producto, cantidad in ((queso, 4), (jamon, 3), (jamon_queso, 2)):
            r = self.post("registrar_entrada", {"producto": producto.id, "cantidad": cantidad})
            self.assertEqual(r.status_code, 200, r.content)

        fila_pan = self.fila(self.hoy, self.pan)
        self.assertEqual((fila_pan["preparados"], fila_pan["existencia"], fila_pan["final"]), (9, 1, 1))
        self.assertEqual(self.fila(self.hoy, queso)["final"], 4)
        self.assertEqual(self.fila(self.hoy, jamon)["final"], 3)
        self.assertEqual(self.fila(self.hoy, jamon_queso)["final"], 2)
        self.assertEqual(ipv_del_dia(self.hoy)["totales"]["unidades_entradas"], 10)

        agotado = self.post("registrar_entrada", {"producto": queso.id, "cantidad": 2})
        self.assertEqual(agotado.status_code, 400)
        self.assertEqual(Entrada.objects.filter(producto=queso, fecha=self.hoy).count(), 1)

        self.client.force_login(self.dep)
        variante_vendida = self.post("registrar_venta", {
            "forma_pago": "efectivo",
            "lineas": json.dumps([{"producto": queso.id, "cantidad": 2}]),
        })
        self.assertEqual(variante_vendida.status_code, 200, variante_vendida.content)
        self.assertEqual(self.fila(self.hoy, self.pan)["final"], 1)
        pan_vendido = self.post("registrar_venta", {
            "forma_pago": "efectivo",
            "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 1}]),
        })
        self.assertEqual(pan_vendido.status_code, 200, pan_vendido.content)
        self.assertEqual(self.fila(self.hoy, self.pan)["final"], 0)
        self.assertEqual(self.fila(self.hoy, queso)["final"], 2)

    def test_preparaciones_de_dias_anteriores_se_arrastran_al_inventario(self):
        queso = Producto.objects.create(nombre="Pan con queso", unidad="Unidad", precio=200)
        Entrada.objects.create(producto=self.pan, fecha=self.ayer, cantidad=5)
        Entrada.objects.create(
            producto=queso, fecha=self.ayer, cantidad=2, cantidad_pan_consumido=2,
        )
        cobro = Cobro.objects.create(fecha=self.ayer)
        Venta.objects.create(cobro=cobro, producto=queso, cantidad=1, precio_unitario=200)

        self.assertEqual(self.fila(self.hoy, self.pan)["inicial"], 3)
        self.assertEqual(self.fila(self.hoy, queso)["inicial"], 1)

    def test_exportacion_excel_refleja_panes_consumidos_en_preparaciones(self):
        from openpyxl import load_workbook

        queso = Producto.objects.create(nombre="Pan con queso", unidad="Unidad", precio=200)
        Entrada.objects.create(producto=self.pan, fecha=self.hoy, cantidad=5)
        Entrada.objects.create(
            producto=queso, fecha=self.hoy, cantidad=2, cantidad_pan_consumido=2,
        )
        pedido = PedidoPendiente.objects.create(nombre_cliente="María", fecha=self.hoy)
        LineaPedidoPendiente.objects.create(
            pedido=pedido, producto=self.pan, cantidad=1, precio_unitario=45,
        )
        self.client.force_login(self.eco)
        respuesta = self.client.get(reverse("exportar"))
        libro = load_workbook(BytesIO(respuesta.content), data_only=False)
        hoja = libro.active
        self.assertEqual(hoja.cell(3, 5).value, "Cantidad total")
        self.assertEqual(hoja.cell(3, 8).value, "Pedidos pendientes (unid.)")
        self.assertEqual(hoja.cell(3, 9).value, "Importe pendiente (CUP)")
        fila_pan = next(fila for fila in range(4, hoja.max_row + 1) if hoja.cell(fila, 1).value == "Pan")
        self.assertEqual(hoja.cell(fila_pan, 7).value, 2)
        self.assertEqual(hoja.cell(fila_pan, 5).value, f"=C{fila_pan}+D{fila_pan}-G{fila_pan}")
        self.assertEqual((hoja.cell(fila_pan, 8).value, hoja.cell(fila_pan, 9).value), (1, 45))
        self.assertEqual(hoja.cell(fila_pan, 10).value, f"=E{fila_pan}-F{fila_pan}-H{fila_pan}-K{fila_pan}")

    def test_gasto_requiere_y_muestra_quien_lo_autoriza(self):
        Entrada.objects.create(producto=self.pan, fecha=self.hoy, cantidad=3)
        self.client.force_login(self.eco)
        pagina = self.client.get(reverse("ipv"))
        self.assertContains(pagina, 'id="movAutorizadoBox"')
        self.assertContains(pagina, 'id="movCategoriaGasto"')
        self.assertContains(pagina, 'id="reportExpenseStats"')
        self.assertContains(pagina, "ipv/js/ipv.js?v=20261214-1")
        faltante = self.post("registrar_gasto", {"producto": self.pan.id, "cantidad": 1})
        self.assertEqual(faltante.status_code, 400)
        self.assertEqual(Gasto.objects.count(), 0)

        guardado = self.post("registrar_gasto", {
            "producto": self.pan.id, "cantidad": 1, "autorizado_por": "Ana López",
        })
        self.assertEqual(guardado.status_code, 200, guardado.content)
        self.assertEqual(Gasto.objects.get().categoria, Gasto.CUENTA_CASA)
        movimientos = self.client.get(reverse("api_movimientos")).json()["movimientos"]
        self.assertEqual(movimientos["gastos"][0]["autorizado_por"], "Ana López")

    def test_categoria_gasto_se_guarda_y_se_resume_en_estadisticas(self):
        Entrada.objects.create(producto=self.pan, fecha=self.hoy, cantidad=5)
        self.client.force_login(self.eco)
        respuesta = self.post("registrar_gasto", {
            "producto": self.pan.id,
            "cantidad": 2,
            "categoria": Gasto.ADMINISTRATIVO,
            "autorizado_por": "Ana López",
        })
        self.assertEqual(respuesta.status_code, 200, respuesta.content)

        movimientos = self.client.get(reverse("api_movimientos")).json()["movimientos"]
        self.assertEqual(movimientos["gastos"][0]["categoria_texto"], "Gasto administrativo")

        reporte = self.client.get(reverse("api_reportes"), {
            "tipo": "movimientos", "desde": self.hoy.isoformat(), "hasta": self.hoy.isoformat(),
        }).json()
        estadisticas = {fila["categoria"]: fila for fila in reporte["gastos_por_tipo"]}
        self.assertEqual(
            (estadisticas[Gasto.ADMINISTRATIVO]["registros"], estadisticas[Gasto.ADMINISTRATIVO]["importe"]),
            (1, 90),
        )
        self.assertEqual(estadisticas[Gasto.CUENTA_CASA]["registros"], 0)
        self.assertEqual(reporte["gastos"][0]["categoria"], Gasto.ADMINISTRATIVO)

        invalido = self.post("registrar_gasto", {
            "producto": self.pan.id,
            "cantidad": 1,
            "categoria": "no_valida",
            "autorizado_por": "Ana López",
        })
        self.assertEqual(invalido.status_code, 400)
        self.assertEqual(Gasto.objects.count(), 1)

    def test_cierres_turno_reciben_folio_unico_por_mes(self):
        from openpyxl import load_workbook

        self.client.force_login(self.eco)
        primer_cierre = self.post("cerrar_turno", {"fecha": self.hoy.isoformat()})
        self.assertEqual(primer_cierre.status_code, 200, primer_cierre.content)
        self.assertEqual(primer_cierre.json()["turno"]["folio_ipv"], f"{self.hoy:%y-%m}-01")

        Turno.objects.create(fecha=self.hoy, abierto_por=self.eco)
        segundo_cierre = self.post("cerrar_turno", {"fecha": self.hoy.isoformat()})
        self.assertEqual(segundo_cierre.status_code, 200, segundo_cierre.content)
        self.assertEqual(segundo_cierre.json()["turno"]["folio_ipv"], f"{self.hoy:%y-%m}-02")

        exportado = self.client.get(reverse("exportar"), {"fecha": self.hoy.isoformat()})
        libro = load_workbook(BytesIO(exportado.content))
        self.assertIn(f"ID del IPV: {self.hoy:%y-%m}-02", libro.active["A1"].value)

        mes_anterior = (self.hoy.replace(day=1) - timedelta(days=1)).replace(day=1)
        Turno.objects.create(fecha=mes_anterior, abierto_por=self.eco)
        cierre_mes_anterior = self.post("cerrar_turno", {"fecha": mes_anterior.isoformat()})
        self.assertEqual(cierre_mes_anterior.status_code, 200, cierre_mes_anterior.content)
        self.assertEqual(cierre_mes_anterior.json()["turno"]["folio_ipv"], f"{mes_anterior:%y-%m}-01")
        self.assertEqual(FolioIPVMensual.objects.count(), 2)

    def test_pedido_pendiente_de_cualquier_producto_resta_stock_sin_contar_ingreso(self):
        Entrada.objects.create(producto=self.pan, fecha=self.hoy, cantidad=5)
        Entrada.objects.create(producto=self.malta, fecha=self.hoy, cantidad=4)
        self.client.force_login(self.dep)
        respuesta = self.post("registrar_venta", {
            "pendiente": "1",
            "nombre_cliente": "María Pérez",
            "lineas": json.dumps([
                {"producto": self.pan.id, "cantidad": 2},
                {"producto": self.malta.id, "cantidad": 1},
            ]),
        })
        self.assertEqual(respuesta.status_code, 200, respuesta.content)
        pedido = PedidoPendiente.objects.get()
        self.assertEqual(pedido.nombre_cliente, "María Pérez")
        self.assertEqual((Cobro.objects.count(), Venta.objects.count()), (0, 0))
        fila_pan = self.fila(self.hoy, self.pan)
        fila_malta = self.fila(self.hoy, self.malta)
        self.assertEqual((fila_pan["ventas"], fila_pan["pedidos_pendientes"], fila_pan["importe_pendiente"], fila_pan["final"]), (0, 2, 90, 3))
        self.assertEqual((fila_malta["ventas"], fila_malta["pedidos_pendientes"], fila_malta["importe_pendiente"], fila_malta["final"]), (0, 1, 270, 3))

        pendientes = self.client.get(reverse("api_pedidos_pendientes")).json()["pedidos"]
        self.assertEqual(len(pendientes), 1)
        self.assertEqual(pendientes[0]["nombre_cliente"], "María Pérez")
        self.assertEqual(pendientes[0]["total"], 360)
        pagina = self.client.get(reverse("ipv"))
        self.assertContains(pagina, 'id="ventaEsPendiente"')
        self.assertContains(pagina, "Pedidos pendientes")
        self.assertContains(pagina, "Cantidad total")
        self.assertContains(pagina, "Importe pendiente (CUP)")

        self.client.force_login(self.eco)
        reporte = self.client.get(reverse("api_reportes"), {
            "tipo": "dia", "fecha": self.hoy.isoformat(),
        }).json()
        self.assertEqual(reporte["totales"]["importe"], 0)

    def test_pagar_pedido_en_turno_posterior_registra_ingreso_sin_doble_descontar_stock(self):
        Turno.objects.create(fecha=self.ayer, abierto_por=self.eco)
        Entrada.objects.create(producto=self.pan, fecha=self.ayer, cantidad=10)
        self.client.force_login(self.dep)
        pedido_respuesta = self.post("registrar_venta", {
            "fecha": self.ayer.isoformat(),
            "pendiente": "1",
            "nombre_cliente": "María Pérez",
            "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 3}]),
        })
        self.assertEqual(pedido_respuesta.status_code, 200, pedido_respuesta.content)
        pedido = PedidoPendiente.objects.get()
        self.assertEqual(self.fila(self.ayer, self.pan)["final"], 7)
        self.assertEqual(self.fila(self.hoy, self.pan)["inicial"], 7)

        self.client.get(reverse("ipv"), {"fecha": self.hoy.isoformat()})
        sin_autorizantes = self.client.post(reverse("pagar_pedido_pendiente", args=[pedido.pk]), {
            "pk": pedido.pk,
            "forma_pago": "transferencia",
            "fecha": self.hoy.isoformat(),
        })
        self.assertEqual(sin_autorizantes.status_code, 400)
        self.assertEqual(Cobro.objects.count(), 0)

        pagado = self.client.post(reverse("pagar_pedido_pendiente", args=[pedido.pk]), {
            "forma_pago": "transferencia",
            "transferencia_autorizada_por": "Ana",
            "transferencia_realizada_por": "Luis",
            "fecha": self.hoy.isoformat(),
        })
        self.assertEqual(pagado.status_code, 200, pagado.content)
        cobro = Cobro.objects.get()
        self.assertEqual(cobro.pedido_pendiente, pedido)
        self.assertEqual((cobro.fecha, cobro.total), (self.hoy, 135))
        self.assertFalse(cobro.lineas.get().descuenta_inventario)
        self.assertEqual(
            (self.fila(self.ayer, self.pan)["pedidos_pendientes"], self.fila(self.ayer, self.pan)["importe_pendiente"]),
            (3, 135),
        )
        self.assertEqual(
            (self.fila(self.hoy, self.pan)["ventas"], self.fila(self.hoy, self.pan)["importe"]),
            (0, 135),
        )
        self.assertEqual(self.client.get(reverse("api_pedidos_pendientes")).json()["pedidos"], [])
        self.assertEqual(self.fila(self.ayer, self.pan)["final"], 7)
        self.assertEqual((self.fila(self.hoy, self.pan)["inicial"], self.fila(self.hoy, self.pan)["final"]), (7, 7))

        self.client.force_login(self.eco)
        reporte = self.client.get(reverse("api_reportes"), {
            "tipo": "dia", "fecha": self.hoy.isoformat(),
        }).json()
        self.assertEqual((reporte["totales"]["importe"], reporte["totales"]["transferencia"]), (135, 135))
        detalle = self.client.get(reverse("api_reportes"), {
            "tipo": "movimientos", "desde": self.hoy.isoformat(), "hasta": self.hoy.isoformat(),
        }).json()
        self.assertEqual(detalle["cobros"][0]["pedido_pendiente"], "María Pérez")

    def test_secretaria_consulta_e_imprime_solo_transferencias_del_dia(self):
        secretaria_grupo, _ = Group.objects.get_or_create(name="Secretaria")
        secretaria = User.objects.create_user("secretaria", password="x")
        secretaria.groups.add(secretaria_grupo)
        transferencia = Cobro.objects.create(
            fecha=self.hoy,
            forma_pago=Cobro.TRANSFERENCIA,
            foto_transferencia=imagen_falsa(),
            transferencia_autorizada_por="Ana",
            transferencia_realizada_por="Luis",
        )
        Venta.objects.create(cobro=transferencia, producto=self.pan, cantidad=2, precio_unitario=45)
        Cobro.objects.create(fecha=self.hoy, forma_pago=Cobro.EFECTIVO)
        Cobro.objects.create(fecha=self.ayer, forma_pago=Cobro.TRANSFERENCIA)

        self.client.force_login(secretaria)
        pagina = self.client.get(reverse("ipv"), {"fecha": self.hoy.isoformat()})
        self.assertEqual(pagina.status_code, 200)
        self.assertTemplateUsed(pagina, "ipv/secretaria.html")
        self.assertContains(pagina, transferencia.foto_transferencia.url)
        self.assertContains(pagina, "Imprimir")
        self.assertEqual(len(pagina.context["transferencias"]), 1)
        self.assertContains(pagina, "Autorizada por: Ana")
        self.assertContains(pagina, "Realizada por: Luis")
        imprimir = self.client.get(reverse("imprimir_comprobante", args=[transferencia.pk]))
        self.assertEqual(imprimir.status_code, 200)
        self.assertContains(imprimir, "Transferencia autorizada por:</strong> Ana")
        self.assertContains(imprimir, "Transferencia realizada por:</strong> Luis")
        efectivo = Cobro.objects.get(forma_pago=Cobro.EFECTIVO)
        self.assertEqual(self.client.get(reverse("imprimir_comprobante", args=[efectivo.pk])).status_code, 404)
        self.assertEqual(self.client.get(reverse("api_ipv")).status_code, 403)
        self.assertEqual(self.client.get(reverse("api_reportes")).status_code, 403)

    def test_porcentaje_vendido_contra_entradas_del_dia(self):
        Entrada.objects.create(producto=self.pan, fecha=self.hoy, cantidad=10)
        self.client.force_login(self.dep)
        r = self.post(
            "registrar_venta",
            {"forma_pago": "efectivo", "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 3}])},
        )
        self.assertEqual(r.status_code, 200)
        totales = ipv_del_dia(self.hoy)["totales"]
        self.assertEqual(totales["unidades_entradas"], 10)
        self.assertEqual(totales["porcentaje_vendido_entradas"], 30)

    def test_fecha_seleccionada_del_turno_se_aplica_a_ventas_y_entradas(self):
        self.client.force_login(self.eco)
        self.client.get(reverse("ipv"), {"fecha": self.ayer.isoformat()})
        r = self.post("abrir_turno", {"fecha": self.ayer.isoformat()})
        self.assertEqual(r.status_code, 200, r.content)
        Entrada.objects.create(producto=self.pan, fecha=self.ayer, cantidad=5)
        self.client.force_login(self.dep)
        self.client.get(reverse("ipv"), {"fecha": self.ayer.isoformat()})
        datos = self.client.get(reverse("api_ipv")).json()["ipv"]
        self.assertEqual(datos["fecha"], self.ayer.isoformat())
        r = self.post(
            "registrar_venta",
            {"forma_pago": "efectivo", "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 2}])},
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(Cobro.objects.get().fecha, self.ayer)

        self.client.force_login(self.eco)
        self.client.get(reverse("ipv"), {"fecha": self.ayer.isoformat()})
        r = self.post("registrar_entrada", {"producto": self.pan.id, "cantidad": 3})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(Entrada.objects.latest("id").fecha, self.ayer)

    def test_fecha_futura_no_puede_usarse_como_fecha_de_turno_o_registro(self):
        futuro = self.hoy + timedelta(days=1)
        self.client.force_login(self.dep)
        pagina = self.client.get(reverse("ipv"), {"fecha": futuro.isoformat()})
        self.assertEqual(pagina.context["ipv"]["fecha"], self.hoy.isoformat())
        r = self.post(
            "registrar_venta",
            {"fecha": futuro.isoformat(), "forma_pago": "efectivo",
             "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 1}])},
        )
        self.assertEqual(r.status_code, 400)

    def test_venta_transferencia_con_foto_y_totales(self):
        self.client.force_login(self.dep)
        Entrada.objects.create(producto=self.malta, fecha=self.hoy, cantidad=10)
        faltan_datos = self.post(
            "registrar_venta",
            {"forma_pago": "transferencia", "lineas": json.dumps([{"producto": self.malta.id, "cantidad": 2}])},
        )
        self.assertEqual(faltan_datos.status_code, 400)
        self.assertEqual(Cobro.objects.count(), 0)
        r = self.post(
            "registrar_venta",
            {
                "forma_pago": "transferencia",
                "foto": imagen_falsa(),
                "transferencia_autorizada_por": "Ana",
                "transferencia_realizada_por": "Luis",
                "lineas": json.dumps([{"producto": self.malta.id, "cantidad": 2}]),
            },
        )
        self.assertEqual(r.status_code, 200, r.content)
        cobro = Cobro.objects.get()
        self.assertTrue(cobro.foto_transferencia.name.endswith(".jpg"))
        self.assertEqual(cobro.transferencia_autorizada_por, "Ana")
        self.assertEqual(cobro.transferencia_realizada_por, "Luis")
        venta_diaria = self.client.get(reverse("api_movimientos")).json()["movimientos"]["cobros"][0]
        self.assertEqual(venta_diaria["transferencia_autorizada_por"], "Ana")
        self.assertEqual(venta_diaria["transferencia_realizada_por"], "Luis")
        self.client.force_login(self.eco)
        reporte = self.client.get(reverse("api_reportes"), {
            "tipo": "movimientos", "desde": self.hoy.isoformat(), "hasta": self.hoy.isoformat(),
        }).json()["cobros"][0]
        self.assertEqual(reporte["transferencia_autorizada_por"], "Ana")
        self.assertEqual(reporte["transferencia_realizada_por"], "Luis")
        t = ipv_del_dia(self.hoy)["totales"]
        self.assertEqual((t["importe"], t["transferencia"], t["efectivo"]), (540, 540, 0))

    def test_dependienta_no_cierra_turno_y_los_cierres_anteriores_no_bloquean_ventas(self):
        CierreTurno.objects.create(
            fecha=self.hoy, efectivo_esperado=0, efectivo_contado=0,
            transferencia=0, total_ventas=0, diferencia=0,
        )
        Entrada.objects.create(producto=self.pan, fecha=self.hoy, cantidad=10)
        self.client.force_login(self.dep)
        self.assertEqual(self.post("cerrar_turno", {"fecha": self.hoy.isoformat()}).status_code, 403)
        self.assertEqual(
            self.post(
                "registrar_venta",
                {"forma_pago": "efectivo", "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 1}])},
            ).status_code, 200,
        )

    def test_economico_abre_cierra_y_reabre_turno_compartido_con_resumen(self):
        self.client.force_login(self.eco)
        abrir = self.post("abrir_turno", {"fecha": self.ayer.isoformat()})
        self.assertEqual(abrir.status_code, 200, abrir.content)
        self.assertTrue(abrir.json()["turno"]["abierto"])
        self.assertEqual(self.post("abrir_turno", {"fecha": self.ayer.isoformat()}).status_code, 400)

        Entrada.objects.create(producto=self.pan, fecha=self.ayer, cantidad=4)
        self.client.force_login(self.dep)
        venta = self.post(
            "registrar_venta",
            {"fecha": self.ayer.isoformat(), "forma_pago": "efectivo",
             "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 2}])},
        )
        self.assertEqual(venta.status_code, 200, venta.content)

        self.client.force_login(self.eco)
        cierre = self.post("cerrar_turno", {"fecha": self.ayer.isoformat()})
        self.assertEqual(cierre.status_code, 200, cierre.content)
        datos = cierre.json()["turno"]
        self.assertTrue(datos["cerrado"])
        self.assertEqual((datos["entradas"]["unidades"], datos["ventas"]["importe"]), (4, 90))
        self.client.force_login(self.dep)
        bloqueada = self.post(
            "registrar_venta",
            {"fecha": self.ayer.isoformat(), "forma_pago": "efectivo",
             "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 1}])},
        )
        self.assertEqual(bloqueada.status_code, 400)

        self.client.force_login(self.eco)
        reabierto = self.post("abrir_turno", {"fecha": self.ayer.isoformat()})
        self.assertEqual(reabierto.status_code, 200, reabierto.content)
        self.assertTrue(reabierto.json()["turno"]["abierto"])

    def test_solo_economico_registra_entradas_y_gastos(self):
        self.client.force_login(self.dep)
        self.assertEqual(self.post("registrar_entrada", {"producto": self.pan.id, "cantidad": 1}).status_code, 403)
        self.assertEqual(self.post("registrar_gasto", {"producto": self.pan.id, "cantidad": 1}).status_code, 403)
        self.client.force_login(self.eco)
        self.assertEqual(self.post("registrar_entrada", {"producto": self.pan.id, "cantidad": 1}).status_code, 200)

    def test_no_se_vende_mas_de_lo_disponible(self):
        self.client.force_login(self.dep)
        Entrada.objects.create(producto=self.pan, fecha=self.hoy, cantidad=3)
        r = self.post("registrar_venta", {"forma_pago": "efectivo", "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 4}])})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.post("registrar_gasto", {"producto": self.pan.id, "cantidad": 4}).status_code, 403)
        self.client.force_login(self.eco)
        r = self.post("registrar_gasto", {
            "producto": self.pan.id, "cantidad": 4, "autorizado_por": "Encargada",
        })
        self.assertEqual(r.status_code, 400)
        self.assertEqual(Venta.objects.count(), 0)

    def test_precio_se_guarda_en_la_venta(self):
        Entrada.objects.create(producto=self.pan, fecha=self.hoy, cantidad=10)
        self.client.force_login(self.dep)
        self.post("registrar_venta", {"forma_pago": "efectivo", "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 2}])})
        self.client.force_login(self.eco)
        r = self.post("editar_producto" if False else "nuevo_producto", {"nombre": "Refresco", "precio": "100"})
        self.assertEqual(r.status_code, 200)
        r = self.client.post(reverse("editar_producto", args=[self.pan.id]), {"precio": "50"})
        self.assertEqual(r.status_code, 200)
        f = self.fila(self.hoy, self.pan)
        self.assertEqual(f["importe"], 90)
        self.assertEqual(f["precio_actual"], 50)

    def test_permisos(self):
        self.client.force_login(self.dep)
        r = self.client.post(reverse("editar_producto", args=[self.pan.id]), {"precio": "1"})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(self.post("registrar_entrada", {"producto": self.pan.id, "cantidad": 5}).status_code, 403)
        datos = self.client.get(reverse("api_ipv"), {"fecha": self.ayer.isoformat()}).json()["ipv"]
        self.assertEqual(datos["fecha"], self.ayer.isoformat())
        self.assertNotIn("entradas", datos["filas"][0])
        self.assertNotIn("gastos", datos["filas"][0])
        self.client.logout()
        self.assertEqual(self.client.get(reverse("api_ipv")).status_code, 401)

    def test_economico_edita_nombre_y_foto(self):
        self.client.force_login(self.eco)
        url = reverse("editar_producto", args=[self.pan.id])
        r = self.client.post(url, {"nombre": "Pan suave"})
        self.assertEqual(r.status_code, 200)
        r = self.client.post(url, {"foto": imagen_falsa()})
        self.assertEqual(r.status_code, 200)
        self.pan.refresh_from_db()
        self.assertEqual(self.pan.nombre, "Pan suave")
        self.assertTrue(self.pan.foto)
        self.assertEqual(self.client.post(url, {"precio": "abc"}).status_code, 400)

    def test_login_con_diseno_cibercafe_conserva_autenticacion_django(self):
        acceso = self.client.get(reverse("login"))
        self.assertEqual(acceso.status_code, 200)
        self.assertContains(acceso, "Tu negocio, claro y bajo control.")
        self.assertContains(acceso, 'name="username"')
        self.assertContains(acceso, 'name="password"')
        self.assertContains(acceso, 'name="csrfmiddlewaretoken"')

        fallido = self.client.post(reverse("login"), {"username": "eco", "password": "incorrecta"})
        self.assertEqual(fallido.status_code, 200)
        self.assertContains(fallido, "Usuario o contraseña incorrectos.")

        correcto = self.client.post(
            reverse("login"),
            {"username": "eco", "password": "x", "next": reverse("ipv")},
        )
        self.assertRedirects(correcto, reverse("ipv"))

    def test_pagina_y_exportacion(self):
        self.client.force_login(self.dep)
        dependienta = self.client.get(reverse("ipv"))
        self.assertEqual(dependienta.status_code, 200)
        self.assertContains(dependienta, "Catálogo disponible")
        self.assertContains(dependienta, "Ventas por fecha")
        self.assertContains(dependienta, "BinarIA S.U.R.L.")
        self.assertContains(dependienta, 'id="depBottomNav"')
        self.assertContains(dependienta, 'viewport-fit=cover')
        self.assertNotContains(dependienta, "Las Cuquis")
        self.assertNotContains(dependienta, "Cerrar turno")
        self.client.force_login(self.eco)
        economico = self.client.get(reverse("ipv"))
        self.assertEqual(economico.status_code, 200)
        self.assertContains(economico, "Reportes de ventas")
        self.assertContains(economico, 'id="tab-reportes"')
        self.assertContains(economico, 'id="reportPeriodTabs"')
        self.assertContains(economico, 'data-report-period="week"')
        self.assertNotContains(economico, 'id="reportTipo"')
        self.assertContains(economico, 'id="reportesVista"')
        self.assertContains(economico, 'id="reportSalesChart"')
        self.assertContains(economico, 'id="reportExpenses"')
        self.assertContains(economico, 'id="reportTooltip"')
        self.assertContains(economico, 'id="ventaAutorizadaPor"')
        self.assertContains(economico, 'id="ventaRealizadaPor"')
        r = self.client.get(reverse("exportar"))
        self.assertEqual(r.status_code, 200)
        self.assertIn("spreadsheetml", r["Content-Type"])

    def test_reportes_economicos_por_periodo_producto_recaudacion_e_historial(self):
        Entrada.objects.create(producto=self.pan, fecha=self.hoy, cantidad=5)
        Gasto.objects.create(
            producto=self.pan, fecha=self.hoy, cantidad=1, nota="consumo", autorizado_por="Ana",
        )
        cobro = Cobro.objects.create(fecha=self.hoy, forma_pago=Cobro.TRANSFERENCIA)
        Venta.objects.create(cobro=cobro, producto=self.pan, cantidad=2, precio_unitario=45)
        self.client.force_login(self.eco)
        for tipo in ("dia", "mes", "ano", "producto", "recaudacion", "movimientos"):
            r = self.client.get(reverse("api_reportes"), {"tipo": tipo, "fecha": self.hoy.isoformat(),
                                                           "desde": self.hoy.isoformat(), "hasta": self.hoy.isoformat()})
            self.assertEqual(r.status_code, 200, r.content)
            self.assertTrue(r.json()["ok"])
        producto = self.client.get(reverse("api_reportes"), {"tipo": "producto", "desde": self.hoy.isoformat(),
                                                              "hasta": self.hoy.isoformat()}).json()
        self.assertEqual(producto["filas"][0]["unidades"], 2)
        recaudacion = self.client.get(reverse("api_reportes"), {"tipo": "recaudacion", "desde": self.hoy.isoformat(),
                                                                 "hasta": self.hoy.isoformat()}).json()
        self.assertEqual(recaudacion["filas"][0]["forma_pago"], Cobro.TRANSFERENCIA)
        historial = self.client.get(reverse("api_reportes"), {"tipo": "movimientos", "desde": self.hoy.isoformat(),
                                                               "hasta": self.hoy.isoformat()}).json()
        self.assertEqual(historial["gastos"][0]["nota"], "consumo")
        self.assertEqual(historial["gastos"][0]["importe"], 45)
        self.assertEqual(historial["gastos"][0]["autorizado_por"], "Ana")
        self.client.force_login(self.dep)
        self.assertEqual(self.client.get(reverse("api_reportes")).status_code, 403)

    def test_presidencia_consulta_reportes_y_pantalla_de_usuarios(self):
        self.client.force_login(self.pres)
        reportes = self.client.get(reverse("api_reportes"), {"tipo": "dia", "fecha": self.hoy.isoformat()})
        self.assertEqual(reportes.status_code, 200)
        usuarios = self.client.get(reverse("api_usuarios"))
        self.assertEqual(usuarios.status_code, 200)
        self.assertEqual(
            next(u for u in usuarios.json()["usuarios"] if u["id"] == self.pres.id)["rol"],
            "presidencia",
        )
        pagina = self.client.get(reverse("ipv"))
        self.assertContains(pagina, "Administración de usuarios")
        self.assertContains(pagina, 'id="tab-usuarios"')
        self.assertContains(pagina, "Comprobantes de transferencia")
        self.assertEqual(
            self.post("registrar_venta", {
                "forma_pago": "efectivo",
                "lineas": json.dumps([{"producto": self.pan.id, "cantidad": 1}]),
            }).status_code,
            403,
        )

        self.client.force_login(self.eco)
        self.assertEqual(self.client.get(reverse("api_usuarios")).status_code, 403)

    def test_presidencia_crea_edita_y_desactiva_usuarios_sin_tocar_superusuarios(self):
        self.client.force_login(self.pres)
        creado = self.post("gestionar_usuario", {
            "username": "nueva",
            "nombre": "Nueva Persona",
            "email": "nueva@example.com",
            "rol": "dependienta",
            "activo": "1",
            "password": "claveSegura123",
        })
        self.assertEqual(creado.status_code, 200, creado.content)
        usuario = User.objects.get(username="nueva")
        self.assertTrue(usuario.check_password("claveSegura123"))
        self.assertTrue(usuario.groups.filter(name="Dependienta").exists())

        editado = self.post("gestionar_usuario", {
            "id": usuario.id,
            "username": "nueva",
            "nombre": "Persona Actualizada",
            "email": "nueva@example.com",
            "rol": "economico",
            "activo": "0",
            "password": "",
        })
        self.assertEqual(editado.status_code, 200, editado.content)
        usuario.refresh_from_db()
        self.assertFalse(usuario.is_active)
        self.assertEqual(usuario.first_name, "Persona Actualizada")
        self.assertTrue(usuario.groups.filter(name="Economico").exists())

        administrador = User.objects.create_superuser("root", "root@example.com", "claveSegura123")
        protegido = self.post("gestionar_usuario", {
            "id": administrador.id,
            "username": "root",
            "rol": "presidencia",
            "activo": "1",
        })
        self.assertEqual(protegido.status_code, 400)

    def test_presidencia_imprime_imagen_de_comprobante(self):
        cobro = Cobro.objects.create(
            fecha=self.hoy,
            forma_pago=Cobro.TRANSFERENCIA,
            foto_transferencia=imagen_falsa(),
        )
        self.client.force_login(self.pres)
        respuesta = self.client.get(reverse("imprimir_comprobante", args=[cobro.id]))
        self.assertEqual(respuesta.status_code, 200)
        self.assertContains(respuesta, "Comprobante de transferencia")
        self.assertContains(respuesta, "/" + cobro.foto_transferencia.url.lstrip("/"))
        reporte = self.client.get(reverse("api_reportes"), {
            "tipo": "movimientos", "desde": self.hoy.isoformat(), "hasta": self.hoy.isoformat(),
        }).json()
        self.assertEqual(reporte["cobros"][0]["id"], cobro.id)
        self.assertEqual(reporte["cobros"][0]["foto"], cobro.foto_transferencia.url)

        self.client.force_login(self.dep)
        self.assertEqual(self.client.get(reverse("imprimir_comprobante", args=[cobro.id])).status_code, 403)

    def test_dependienta_consumo_voucher_y_lo_ve_en_historial_del_dia(self):
        voucher = VoucherAcceso.objects.create(codigo="WIFI-ABC-123")
        self.client.force_login(self.dep)
        disponible = self.client.get(reverse("voucher_disponible"))
        self.assertEqual(disponible.status_code, 200)
        self.assertEqual(disponible.json()["voucher"]["codigo"], voucher.codigo)

        consumido = self.post("consumir_voucher", {"id": voucher.id})
        self.assertEqual(consumido.status_code, 200, consumido.content)
        voucher.refresh_from_db()
        self.assertEqual(voucher.consumido_por, self.dep)
        self.assertIsNotNone(voucher.consumido_en)
        self.assertIsNone(self.client.get(reverse("voucher_disponible")).json()["voucher"])

        movimientos = self.client.get(reverse("api_movimientos"), {"fecha": self.hoy.isoformat()}).json()["movimientos"]
        self.assertEqual(
            [(fila["codigo"], fila["hora"]) for fila in movimientos["vouchers"]],
            [(voucher.codigo, timezone.localtime(voucher.consumido_en).strftime("%H:%M"))],
        )
        repetido = self.post("consumir_voucher", {"id": voucher.id})
        self.assertEqual(repetido.status_code, 409)

    def test_importar_vouchers_csv_e_informar_codigos_existentes(self):
        VoucherAcceso.objects.create(codigo="YA-CARGADO")
        self.client.force_login(self.eco)
        archivo = SimpleUploadedFile(
            "vouchers.csv",
            "Reporte de vouchers\nGenerado el 2026-12-14\nSucursal,IPV\nTotal,3\n\nNotas,ignorar\n\n"
            "NUEVO-1\nYA-CARGADO\nNUEVO-2\n".encode("utf-8"),
            content_type="text/csv",
        )
        respuesta = self.post("importar_vouchers", {"archivo": archivo})
        self.assertEqual(respuesta.status_code, 200, respuesta.content)
        self.assertEqual(respuesta.json()["importados"], 2)
        self.assertEqual(respuesta.json()["existentes"], 1)
        self.assertEqual(
            set(VoucherAcceso.objects.values_list("codigo", flat=True)),
            {"YA-CARGADO", "NUEVO-1", "NUEVO-2"},
        )

        self.client.force_login(self.dep)
        no_autorizada = self.post("importar_vouchers", {"archivo": SimpleUploadedFile("codigos.csv", b"OTRO\n")})
        self.assertEqual(no_autorizada.status_code, 403)

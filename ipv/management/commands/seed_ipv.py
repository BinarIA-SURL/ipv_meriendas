from django.contrib.auth.models import Group, User
from django.core.management.base import BaseCommand

from ipv.models import Producto

PRODUCTOS = [
    ("Pan", "Unidad", 45),
    ("Pan con queso", "Unidad", 200),
    ("Vaso de malta", "Vaso", 270),
    ("Pomito de malta", "Pomo", 700),
]


class Command(BaseCommand):
    help = "Crea los grupos, los usuarios iniciales y los productos de las meriendas."

    def add_arguments(self, parser):
        parser.add_argument("--password", default="ipv12345", help="Contraseña inicial de los usuarios creados.")

    def handle(self, *args, **opciones):
        grupo_dep, _ = Group.objects.get_or_create(name="Dependienta")
        grupo_eco, _ = Group.objects.get_or_create(name="Economico")
        Group.objects.get_or_create(name="Presidencia")

        for nombre, grupo in (("dependienta", grupo_dep), ("economico", grupo_eco)):
            usuario, creado = User.objects.get_or_create(username=nombre)
            if creado:
                usuario.set_password(opciones["password"])
                usuario.save()
                self.stdout.write(self.style.SUCCESS(f"Usuario creado: {nombre} / {opciones['password']}"))
            usuario.groups.add(grupo)

        if not Producto.objects.exists():
            for orden, (nombre, unidad, precio) in enumerate(PRODUCTOS, start=1):
                Producto.objects.create(nombre=nombre, unidad=unidad, precio=precio, orden=orden)
            self.stdout.write(self.style.SUCCESS("Productos iniciales creados."))
        self.stdout.write("Listo. Cambia las contraseñas con: python manage.py changepassword <usuario>")

"""Tests for the Django project reader (pytechie_django.py). Django itself is not needed: the sources are read with ast."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402

FILES = {
    "manage.py": 'import os\nos.environ.setdefault("DJANGO_SETTINGS_MODULE", "site1.settings")\n',
    "site1/__init__.py": "",
    "site1/settings.py": 'from pathlib import Path\nBASE_DIR = Path(__file__).resolve().parent.parent\n'
                         'INSTALLED_APPS = ["django.contrib.admin", "shop.apps.ShopConfig"]\nROOT_URLCONF = "site1.urls"\n'
                         'TEMPLATES = [{"DIRS": [BASE_DIR / "templates"], "APP_DIRS": True}]\n',
    "site1/urls.py": 'from django.urls import include, path\nurlpatterns = [\n    path("shop/", include("shop.urls")),\n]\n',
    "shop/__init__.py": "",
    "shop/models.py": "from django.db import models\n\n\nclass Product(models.Model):\n    name = models.CharField(max_length=9)\n"
                      "    owner = models.ForeignKey('auth.User', on_delete=models.CASCADE)\n",
    "shop/views.py": 'from django.shortcuts import render\n\n\ndef product_list(request):\n    return render(request, "shop/list.html")\n',
    "shop/urls.py": 'from django.urls import path\nfrom . import views\nurlpatterns = [\n    path("<int:pk>/", views.product_list, name="product-list"),\n]\n',
    "shop/admin.py": "from django.contrib import admin\nfrom .models import Product\nadmin.site.register([Product])\n",
    "templates/base.html": "{% block content %}{% endblock %}\n",
    "shop/templates/shop/list.html": '{% extends "base.html" %}\n<a href="{% url "product-list" 1 %}">x</a>\n',
}


class DjangoTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.dir.name)
        for name, text in FILES.items():
            path = os.path.join(self.root, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write(text)

    def tearDown(self):
        self.dir.cleanup()

    def p(self, rel, line, column, source=None):
        path = os.path.join(self.root, rel)
        return {"root": self.root, "path": path, "line": line, "column": column,
                "source": FILES.get(rel, "") if source is None else source}

    def test_info_reads_apps_urls_and_templates(self):
        d = h.django_info({"root": self.root})
        self.assertEqual(d["settingsModule"], "site1.settings")
        [shop] = d["apps"]  # django.contrib apps are not local
        self.assertEqual(shop["name"], "shop")
        self.assertEqual(shop["models"], [{"name": "Product", "line": 4, "fields": ["name", "owner"]}])
        self.assertEqual([v["name"] for v in shop["views"]], ["product_list"])
        self.assertEqual(shop["admin"], [{"name": "Product", "line": 3}])
        self.assertEqual([(u["route"], u["name"]) for u in d["urls"]], [("shop/<int:pk>/", "product-list")])
        self.assertEqual(sorted(t["name"] for t in d["templates"]), ["base.html", "shop/list.html"])
        self.assertEqual(h.django_info({"root": os.path.join(self.root, "shop")}), {"django": False})

    def test_navigation_from_python_and_templates(self):
        t = h.django_target(self.p("shop/views.py", 5, 30))
        self.assertEqual(t, {"path": os.path.join(self.root, "shop/templates/shop/list.html"), "line": 1})
        u = h.django_target(self.p("shop/templates/shop/list.html", 2, 22))  # inside href="{% url "..." %}"
        self.assertEqual(u, {"path": os.path.join(self.root, "shop/urls.py"), "line": 4})
        self.assertIsNone(h.django_target(self.p("shop/views.py", 1, 5)))

    def test_management_commands(self):
        os.makedirs(os.path.join(self.root, "shop/management/commands"))
        for n in ("__init__.py", "import_prices.py", "_util.py"):
            open(os.path.join(self.root, "shop/management/commands", n), "w").close()
        self.assertEqual(h.django_info({"root": self.root})["apps"][0]["commands"], ["import_prices"])

    def test_add_app_keeps_the_list_layout(self):
        settings = os.path.join(self.root, "site1/settings.py")
        cases = {
            'INSTALLED_APPS = [\n    "a",\n    "b",\n]\n': 'INSTALLED_APPS = [\n    "a",\n    "b",\n    "blog",\n]\n',
            "INSTALLED_APPS = [\n    'a',\n    'b'  # last\n]\n": "INSTALLED_APPS = [\n    'a',\n    'b',  # last\n    'blog',\n]\n",
            'INSTALLED_APPS = ("a", "b")\n': 'INSTALLED_APPS = ("a", "b", "blog")\n',
            "INSTALLED_APPS = []\n": 'INSTALLED_APPS = ["blog"]\n',
        }
        for before, after in cases.items():
            with open(settings, "w", encoding="utf-8") as f:
                f.write(before)
            got = h.django_add_app({"root": self.root, "name": "blog"})
            self.assertEqual((got["path"], got["text"]), (settings, after), before)
        with open(settings, "w", encoding="utf-8") as f:
            f.write('INSTALLED_APPS = ["blog"]\n')
        self.assertEqual(h.django_add_app({"root": self.root, "name": "blog"})["text"], 'INSTALLED_APPS = ["blog"]\n')

    def test_register_admin_new_model_and_view(self):
        from pytechie_refactor import RefactorError
        with self.assertRaises(RefactorError):  # Product is registered already
            h.django_register_admin({"root": self.root, "app": "shop", "model": "Product"})
        with open(os.path.join(self.root, "shop/models.py"), "a", encoding="utf-8") as f:
            f.write("\n\nclass Order(models.Model):\n    pass\n")
        got = h.django_register_admin({"root": self.root, "app": "shop", "model": "Order"})
        self.assertEqual(got["text"], "from django.contrib import admin\nfrom .models import Product, Order\n"
                                      "admin.site.register([Product])\nadmin.site.register(Order)\n")
        m = h.django_new_model({"root": self.root, "app": "shop", "name": "Article"})
        self.assertTrue(m["text"].endswith("\n\n\nclass Article(models.Model):\n    name = models.CharField(max_length=200)\n\n"
                                           "    def __str__(self):\n        return self.name\n"))
        self.assertEqual(m["text"].split("\n")[m["line"] - 1], "class Article(models.Model):")
        v = h.django_new_view({"root": self.root, "app": "shop", "name": "article_detail"})
        self.assertIn('def article_detail(request):\n    return render(request, "shop/article_detail.html")\n', v["text"])
        self.assertEqual(v["template"], os.path.join(self.root, "shop/templates/shop/article_detail.html"))
        with self.assertRaises(RefactorError):
            h.django_new_view({"root": self.root, "app": "shop", "name": "product_list"})
        # an app without the file yet: the import comes first
        os.remove(os.path.join(self.root, "shop/admin.py"))
        got = h.django_register_admin({"root": self.root, "app": "shop", "model": "Order"})
        self.assertEqual(got["text"], "from django.contrib import admin\nfrom .models import Order\n\nadmin.site.register(Order)\n")

    def test_completions(self):
        def labels(rel, text):
            return [i["label"] for i in h.django_complete(self.p(rel, 1, len(text), text))]
        self.assertEqual(sorted(labels("shop/x.py", 'render(request, "sh')), ["base.html", "shop/list.html"])
        self.assertEqual(labels("shop/x.py", 'reverse("pro'), ["product-list"])
        self.assertEqual(labels("shop/x.py", 'x = "pro'), [])
        self.assertEqual(labels("templates/x.html", '{% url "'), ["product-list"])
        self.assertIn("endblock", labels("templates/x.html", "{% end"))
        self.assertIn("upper", labels("templates/x.html", "{{ name|up"))
        got = labels("shop/x.py", "from django.conf import settings\nx = settings.RO".split("\n")[1])
        self.assertEqual(got[:2], ["BASE_DIR", "INSTALLED_APPS"])  # the project's own, then Django's
        self.assertIn("STATIC_URL", got)


if __name__ == "__main__":
    unittest.main()

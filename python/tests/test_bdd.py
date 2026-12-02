"""Tests for BDD step definitions (pytechie_bdd.py): behave and pytest-bdd."""
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pytechie_helper as h  # noqa: E402

BEHAVE_STEPS = '''from behave import given, then, use_step_matcher


@given("the cart has {count:d} items")
def step_impl(context, count):
    context.count = count


use_step_matcher("re")


@then(r"the total is (?P<total>\\d+) euros")
def step_impl(context, total):
    assert total
'''

PYTEST_BDD = '''from pytest_bdd import given, parsers, scenarios, when

scenarios("../features/pay.feature")


@given(parsers.parse("a user named {name}"))
def user(name):
    return name


@when("I pay")
def pay():
    pass
'''


class BddTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.dir.name)

    def tearDown(self):
        self.dir.cleanup()

    def write(self, rel, text):
        path = os.path.join(self.root, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        return path

    def test_behave_steps_and_matchers(self):
        self.write("features/steps/cart_steps.py", BEHAVE_STEPS)
        r = h.bdd_steps({"root": self.root})
        self.assertEqual(r["framework"], "behave")
        given, then = r["steps"]
        self.assertEqual((given["keyword"], given["kind"], given["line"]), ("given", "parse", 5))
        self.assertTrue(re.fullmatch(given["pattern"], "the cart has 3 items"))
        self.assertFalse(re.fullmatch(given["pattern"], "the cart has many items"))
        self.assertEqual(then["kind"], "re")
        self.assertTrue(re.fullmatch(then["pattern"], "the total is 12 euros"))

    def test_pytest_bdd_steps_and_bindings(self):
        test = self.write("tests/test_pay.py", PYTEST_BDD)
        r = h.bdd_steps({"root": self.root})
        self.assertEqual(r["framework"], "pytest-bdd")
        self.assertEqual([(s["keyword"], s["kind"]) for s in r["steps"]], [("given", "parse"), ("when", "exact")])
        self.assertTrue(re.fullmatch(r["steps"][0]["pattern"], "a user named Ada"))
        self.assertEqual(r["bindings"], [{"test": test, "feature": os.path.join(self.root, "features", "pay.feature"), "line": 3}])

    def test_create_behave_step(self):
        steps = self.write("features/steps/cart_steps.py", BEHAVE_STEPS)
        feature = self.write("features/cart.feature", "Feature: Cart\n")
        r = h.bdd_create_step({"root": self.root, "framework": "behave", "keyword": "When", "text": 'I add "apple" 2 times', "feature": feature})
        self.assertEqual(r["path"], steps)
        self.assertIn("from behave import given, then, use_step_matcher, when\n", r["text"])
        self.assertTrue(r["text"].endswith(
            "@when('I add \"{text}\" {number2:d} times')\ndef step_impl(context, text, number2):\n"
            "    raise NotImplementedError('When I add \"apple\" 2 times')\n"))
        self.assertEqual(r["text"].split("\n")[r["line"] - 1], "@when('I add \"{text}\" {number2:d} times')")

    def test_create_steps_file_and_pytest_bdd_step(self):
        feature = self.write("features/new.feature", "Feature: New\n")
        r = h.bdd_create_step({"root": self.root, "framework": "behave", "keyword": "Given", "text": "a clean slate", "feature": feature})
        self.assertEqual(r["path"], os.path.join(self.root, "features", "steps", "steps.py"))
        self.assertEqual(r["text"], "from behave import given\n\n\n@given('a clean slate')\ndef step_impl(context):\n"
                                    "    raise NotImplementedError('Given a clean slate')\n")
        test = self.write("tests/test_pay.py", PYTEST_BDD)
        r = h.bdd_create_step({"root": self.root, "framework": "pytest-bdd", "keyword": "Then", "text": "I get 3 receipts",
                               "feature": os.path.join(self.root, "features", "pay.feature")})
        self.assertEqual(r["path"], test)
        self.assertIn("from pytest_bdd import given, parsers, scenarios, when, then\n", r["text"])
        self.assertIn("@then(parsers.parse('I get {number:d} receipts'))\ndef _(number):\n", r["text"])


if __name__ == "__main__":
    unittest.main()

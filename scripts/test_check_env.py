import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().with_name("check_env.sh")


class CheckEnvTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / ".env.example").write_text("HOST=template-value\nTOKEN=hidden-value\n")

    def check(self, contents=None, *, valid=False):
        if contents is not None:
            (self.root / ".env").write_text(contents)
        result = subprocess.run(
            [SCRIPT], cwd=self.root, env={"PATH": os.environ["PATH"]},
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        self.assertNotIn("-value", result.stdout)
        self.assertEqual(result.returncode == 0, valid, result.stdout)
        return result.stdout

    def test_missing_file(self):
        self.assertIn(".env", self.check())

    def test_missing_keys(self):
        output = self.check("# HOST=private-value\n\n")
        self.assertIn("Missing key: HOST", output)
        self.assertIn("Missing key: TOKEN", output)

    def test_unknown_key(self):
        output = self.check("HOST=local-value\nTOKEN=abc-value\nTOKNE=private-value=extra\n")
        self.assertIn("Unknown key: TOKNE", output)

    def test_deployment_overrides(self):
        overrides = ("DOCKER_DATABASE_URL", "THOTH_BACKEND_IMAGE", "THOTH_WEB_IMAGE", "THOTH_HTTP_PORT")
        contents = "HOST=local-value\nTOKEN=\n" + "".join(f"{key}=private-value\n" for key in overrides)
        self.assertIn("OK", self.check(contents, valid=True))

    def test_export_and_comments(self):
        self.check("  # comment\n\n  export HOST=local-value\nexport TOKEN=$(exit 1)\n", valid=True)

    def test_custom_paths(self):
        template = self.root / "sample"
        template.write_text("export CUSTOM=template-value\n")
        result = subprocess.run(
            [SCRIPT], cwd=self.root, env=dict(os.environ, ENV_TEMPLATE=str(template), ENV_FILE=str(template)),
            capture_output=True, text=True,
        )
        self.assertNotIn("-value", result.stdout + result.stderr)
        self.assertEqual(result.returncode, 0)

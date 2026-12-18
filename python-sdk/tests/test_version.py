from pathlib import Path

import kallido


def test_package_metadata_matches_both_version_exports():
    manifest = Path(__file__).resolve().parents[1] / "pyproject.toml"
    lines = manifest.read_text(encoding="utf-8").splitlines()
    assert kallido.client.__version__ == kallido.__version__
    assert f'version = "{kallido.__version__}"' in lines

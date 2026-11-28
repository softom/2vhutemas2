"""Compare a committed migration set with the live journal without changing either."""
import argparse
import hashlib
import subprocess

import migrate


def git(*args):
    return subprocess.check_output(["git", "-C", str(migrate.ROOT), *args])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="2vhutemas")
    args = parser.parse_args()
    revision = git("rev-parse", "HEAD").decode().strip()
    paths = git("ls-tree", "-r", "--name-only", revision, "db/migrations").decode().splitlines()
    expected = {}
    for path in paths:
        name = path.rsplit("/", 1)[-1]
        if not migrate.re.fullmatch(r"[0-9]{4}_.+\.sql", name):
            continue
        number = int(name[:4])
        if number in expected:
            raise SystemExit(f"Duplicate migration number {number}")
        body = git("show", f"{revision}:{path}").replace(b"\r\n", b"\n")
        expected[number] = (name, hashlib.sha256(body).hexdigest())
    journal = migrate.applied(args.host)
    if not journal or not expected:
        raise SystemExit("Missing journal or migration set")
    actual = {n: (row["name"], row["checksum"]) for n, row in journal["by_number"].items()}
    mismatches = [n for n in sorted(actual.keys() | expected.keys()) if actual.get(n) != expected.get(n)]
    if mismatches:
        raise SystemExit(f"Migration differences: {mismatches}")
    print(f"{revision}: {len(expected)} committed migrations match the database journal")


if __name__ == "__main__":
    main()

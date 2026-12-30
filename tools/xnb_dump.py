"""Dump printable strings from a Stardew Valley .xnb (LZ4-compressed) content file.

Usage: python xnb_dump.py <path.xnb> [--type]

Prints the type-reader table (from the header) and every printable run of
characters found in the decompressed payload. Good enough to read Data/Shirts,
Data/Pants and Strings lookups without a full XNB parser.
"""
import sys
import lz4.block


def read_xnb(path):
    with open(path, "rb") as fh:
        data = fh.read()
    if data[:3] != b"XNB":
        raise ValueError("not an xnb file")
    # header: 'XNB' + target char + version byte + flags byte
    flags = data[4 + 1 - 1 + 1] if False else data[5]
    size = int.from_bytes(data[6:10], "little")
    compressed = bool(flags & 0x80)
    if compressed:
        decomp_size = int.from_bytes(data[10:14], "little")
        payload = lz4.block.decompress(data[14:], uncompressed_size=decomp_size)
    else:
        payload = data[10:]
    return payload


def printable_runs(blob, minlen=3):
    out, cur = [], []
    for byte in blob:
        ch = chr(byte)
        if 32 <= byte < 127 or byte >= 0xA0:
            cur.append(ch)
        else:
            if len(cur) >= minlen:
                out.append("".join(cur))
            cur = []
    if len(cur) >= minlen:
        out.append("".join(cur))
    return out


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    payload = read_xnb(sys.argv[1])
    runs = printable_runs(payload)
    print(f"decompressed bytes: {len(payload)}, runs: {len(runs)}")
    for r in runs[:400]:
        print(r)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

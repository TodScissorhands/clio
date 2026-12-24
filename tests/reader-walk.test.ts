import { expect, test } from "bun:test";
import { join } from "node:path";

// scripts/reader-walk/walk.py compares two pictures for "ended where it should".
// The scroll bar's thumb and a match box drawn a hair to one side are not a
// difference; a moved line, a missing box or another footer are.
const script = `
import sys
sys.path.insert(0, sys.argv[1])
from walk import W, H, differs
FOOT = H - 6
def page(shift=0, thumb=80, box=0, boxed=True, percent=0):
    rows = [bytearray([255] * W) for _ in range(H)]
    for line in range(20):
        for x in range(40, 260):
            if (x * 7 + line * 13) % 5 < 3:
                for y in (0, 1): rows[8 + line * 9 + shift + y][x] = 90
    if boxed:
        for x in range(100, 114): rows[60][x] = rows[68][x] = 120 if not box else 187
        if box:
            for x in range(100, 114): rows[59][x] = rows[67][x] = 187
    for y in range(thumb, thumb + 7): rows[y][W - 2] = rows[y][W - 1] = 200
    for y in range(FOOT, H):
        for x in range(W): rows[y][x] = 20
    for x in range(280 + percent, 290 + percent): rows[H - 3][x] = 180
    return bytes(b"".join(rows))
base = page()
print([differs(base, other, FOOT) for other in (
    page(), page(thumb=100), page(box=1), page(shift=1), page(shift=9), page(boxed=False), page(percent=4), bytes([255] * (W * H)))])
`;

test("the reader walk ignores the scroll bar and a hair's breadth, not a real change", () => {
  const run = Bun.spawnSync(["python3", "-B", "-c", script, join(import.meta.dir, "../scripts/reader-walk")]);
  expect(run.stderr.toString()).toBe("");
  expect(JSON.parse(run.stdout.toString().toLowerCase())).toEqual([false, false, false, true, true, true, true, true]);
});

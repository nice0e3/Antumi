# Codex Pet Import & Specification Guide

Alongside Antumi's native pet format, Antumi can import and run **Codex Pet V1 / V2** spritesheet pets locally and browse, preview, and install community pets from **Petdex**. Antumi's native format, rigging, dynamic eyes, and official catalog remain intact and separate.

## 1. Ways to import pets

Open **Settings → Pet → My Pets** to import resources:

- **Import ZIP**: Pick a ZIP containing `pet.json` and `spritesheet.webp` (either flat at the archive root or inside one top-level folder), or a valid Antumi native Format 1 ZIP.
- **Import folder**: Pick a local folder containing `pet.json` and `spritesheet.webp` (or Antumi native `manifest.json` + atlases).
- **Scan local Codex pets**: Read-only scan of `CODEX_HOME/pets`, `~/.codex/pets`, and standard local install paths. Importing copies only the validated pet assets into Antumi's own pet directory without modifying or deleting the original Codex files.
- **Community (Petdex)**: Browse, search, filter by kind and vibe, preview animations, and install with one click in the **Community** tab. Installed pets are stored locally and continue working offline.

## 2. Codex Pet V1 / V2 specification

Each Codex pet package provides a static transparent RGBA WebP (`spritesheet.webp`, animated WebP is rejected) and `pet.json`:

```json
{
  "id": "my-pet",
  "displayName": "My Pet",
  "description": "An animated coding companion",
  "spritesheetPath": "spritesheet.webp",
  "spriteVersionNumber": 2
}
```

### Spritesheet grid (8 columns, canonical 192 × 208 px per cell)

| Version | Grid | Canonical size | Contents |
|---|---|---|---|
| **V1** (`spriteVersionNumber: 1` or omitted) | 8 cols × 9 rows | `1536 × 1872` | 9 core animation states |
| **V2** (`spriteVersionNumber: 2`) | 8 cols × 11 rows | `1536 × 2288` | 9 core states + rows 9–10 16-direction gaze tracking |

Row mapping (leave unused trailing cells transparent):

| Row | State | Frames | Usage in Antumi |
|---|---|---|---|
| 0 | `idle` | 6 | Idle, plus calm fallback for sitting and napping |
| 1 | `running-right` | 8 | Walking / sprinting right |
| 2 | `running-left` | 8 | Walking left (uses dedicated left-facing art without mirroring asymmetric details) |
| 3 | `waving` | 4 | Greeting wave |
| 4 | `jumping` | 5 | Celebration jump and airborne/drag pose |
| 5 | `failed` | 8 | Failed turn or task |
| 6 | `waiting` | 6 | Awaiting approval or user input |
| 7 | `running` | 6 | Agent thinking or running tools |
| 8 | `review` | 6 | Reviewing outputs |
| 9–10 (V2 only) | 16 look directions | 8 + 8 | Clockwise from North (0° = up) for pointer gaze tracking |

## 3. Security & licensing

- Imported packages are treated strictly as static data: Antumi validates and copies only the manifest and static WebP spritesheet, and never executes scripts or binaries from a package.
- Single Codex spritesheets are capped at 8 MiB and local ZIPs at 12 MiB. Corrupted images, invalid ZIPs, unsafe paths, or missing files are rejected cleanly without affecting the active pet.
- Community assets remain under their respective authors' and community terms. Antumi never fabricates missing author or license metadata and does not bundle third-party community art.

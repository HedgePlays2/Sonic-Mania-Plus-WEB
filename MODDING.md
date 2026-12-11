# Sonic Mania Plus Web — Mod Loader

This project is restarting its browser mod loader with a deliberately small first target: **standard Sonic Mania data mods**.

## First-version support

- Import a standard Sonic Mania mod as a `.zip` archive.
- Read the mod's `mod.ini` metadata.
- Collect loose files from its `Data/` folder.
- Store installed mods in this browser using IndexedDB.
- Enable, disable, and remove mods.
- Apply enabled asset files to the game's Emscripten virtual filesystem during startup.

A typical archive looks like:

```text
ExampleMod.zip
└── ExampleMod/
    ├── mod.ini
    └── Data/
        └── Sprites/
            └── ...
```

The archive can also contain `mod.ini` and `Data/` directly at its root.

## Compatibility boundary

This browser port currently uses a prebuilt `RSDKv5U.js` / WebAssembly engine. The new manager does not execute native Windows DLLs or RSDK `LogicFile` modules. Those require an engine build with the corresponding RSDK mod-loader/GameAPI support.

Asset injection is the first implementation milestone. A mod appearing in the installed list does not by itself prove that the game's asset resolver uses the injected loose file instead of the packed `Data.rsdk` archive. We must verify actual in-game replacements with a small known data mod before calling asset compatibility complete.

## Safety and limits

- ZIP archives are limited to 100 MB compressed and 256 MB extracted.
- Archive paths are checked to reject traversal paths.
- Browser JavaScript and arbitrary WebAssembly from mod archives are not executed.
- Mods are stored locally in the current browser profile; they are not uploaded to GitHub.
- Only install mods from creators you trust.

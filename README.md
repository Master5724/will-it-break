# will-it-break

Will your Paper/Spigot plugins break on the next Minecraft version? Drop the jars
in, get an answer per plugin and per version, before you update the server.

- **Web:** https://master5724.github.io/will-it-break/ — drag in your `plugins`
  folder. Runs in your browser; the jars are never uploaded.
- **CLI:** `npx will-it-break plugins/ --target 26.4`

```
$ npx will-it-break plugins/ --target all

plugin           1.20.4    1.20.6    1.21.1    1.21.4    1.21.11   26.1.2    26.2      26.3
LuckPerms        ok        ok        ok        ok        ok        ok        ok        ok
PlaceholderAPI   test      test      test      test      ok        ok        test      test
WorldEdit        BREAKS    BREAKS    BREAKS    BREAKS    BREAKS    test      test      test
```

Each result is one of three verdicts:

| Verdict | Meaning |
|---|---|
| **Probably works** | Every API class, method and field the plugin links against exists in that version. |
| **Needs testing** | Something can go either way: server internals, reflection, renamed constants, types the server rewrites at load. |
| **Will break** | A concrete reason it fails: a method or class that does not exist there, a newer Java than that server runs, an `api-version` the server refuses. |

## How it works

There is no hand-written list of breaking changes. The checker compares the plugin
against the real API of each version:

1. The API jars of every supported version (paper-api plus the libraries it
   exposes: adventure, bungeecord-chat, brigadier) are downloaded from the
   PaperMC maven repository and turned into a symbol index (`indexes/`).
2. Every `.class` in the plugin is read (constant pool only; method bodies are
   not decoded) to collect each class, method and field it links against.
3. Each symbol is resolved against the target version, walking superclasses and
   interfaces the way the JVM does. Classes shaded inside the plugin are ignored.
4. A missing symbol is looked up in the other versions too, so the report can say
   "last seen in 1.20.4" or "only exists from 26.3".

On top of that it checks:

- **Server internals:** versioned `org.bukkit.craftbukkit.v1_x_Ry` / NMS
  references, unversioned `net.minecraft` code, and reflection that builds class
  names from the CraftBukkit package version. Paper dropped that version in
  1.20.5, so `split(".")[3]` fails there.
- **The 26.x version scheme:** code that parses the server version expecting
  `1.x`.
- **Java:** the class file version against the Java the server needs.
- **`plugin.yml` / `paper-plugin.yml`:** a missing `api-version` (legacy mode),
  an `api-version` newer than the server, and hard dependencies.

### Avoiding false alarms

A wrong "Will break" on a plugin that works is the worst thing this tool can
say, so several cases are softened on purpose:

- **Server rewrites.** Paper and Spigot rewrite some bytecode at load: renamed
  enum constants, enums that became interfaces. Those are "Needs testing", not
  errors.
- **Spigot-only API.** Paper 26.4 removed the `spigot()` config getters
  (`Server.Spigot.getConfig()` and friends). Plugins usually call them only when
  they are not running on Paper, so a missing `…$Spigot` method is "Needs testing".
- **Per-version adapters.** Multi-version plugins carry adapter packages such as
  `v1_21_R3` or `v26_1`. Only the one the server would load is checked.
- **Code for other platforms.** Velocity, BungeeCord and Fabric code inside
  universal jars is skipped.
- **Legacy calls.** A call to something removed before the plugin's own build
  API is version-guarded legacy code, so it is reported as info. The build API is
  inferred from the newest API symbol the plugin uses.
- **Enum switches.** Field reads inside javac's enum-switch helpers are skipped,
  because they already catch `NoSuchFieldError`.

`npm run acceptance` downloads the current builds of popular plugins that declare
support for the newest version (LuckPerms, WorldEdit, WorldGuard, ViaVersion,
PlaceholderAPI, TAB, …). It fails if any of them gets "Will break".

### Limits

- It is a static check. It sees what a plugin links against, not which code
  paths run. It does not run the plugin.
- Reflection and server internals can only be flagged, not verified.
- Plugin-to-plugin APIs (Vault, ProtocolLib, …) are not checked. Dependencies
  are listed so you can check them too.

## CLI

```
npx will-it-break <plugin.jar | plugins-folder>... [--target <version>] [--json]

  --target, -t   Version to check against (default: newest). A prefix works
                 ("1.21" = newest 1.21.x); "all" checks every one;
                 several: --target 1.21.4,26.4
  --json         Machine-readable output
  --verbose, -v  List every class involved
  --list         Show the versions this build knows
```

Exit code `2` when at least one plugin will break, so it can gate an upgrade script.

## Development

```
npm install
npm test               # unit tests on compiled Java fixtures (test/fixtures)
npm run build-index    # refresh indexes/ from repo.papermc.io (needs a JDK on PATH)
npm run acceptance     # real plugins from Modrinth, must give zero "Will break"
npm run site           # web page into site/dist
```

Adding a Minecraft version: add it to `TARGETS` in `scripts/build-index.ts` and
run `npm run build-index`. A 26.x version with no stable Paper build yet is indexed
from its newest alpha/beta build and labelled as such in the CLI and on the page;
run `npm run build-index -- <version>` again once a stable build is out.

Supported versions: 1.20.4, 1.20.6, 1.21.1, 1.21.4, 1.21.11, 26.1.2, 26.2, 26.3 and
26.4 (from Paper alpha build 70 until a stable build is out).

## Use of AI

This project was built with an LLM, and r/admincraft rule 9 asks for disclosure,
so here it is:

- **Model:** Claude Opus 5.5 (Anthropic), through Claude Code.
- **How:** I chose what to check, set the rule that a false "Will break" is
  unacceptable, and chose the plugins to test against. The model wrote most of
  the code and tests. Every heuristic was then checked by running the tool on
  real plugin jars and fixing what it got wrong.
- **How much:** most of the code was written by the model. None of the results
  come from an AI: the checker is ordinary deterministic code, with no model
  involved when it runs.

## License

MIT

Made by the team behind [Voxen Engine](https://www.voxen.it), which ports plugins that will-it-break flags.

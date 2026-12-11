/* Sonic Mania Plus Web — clean browser mod manager.
   First target: standard data-only Sonic Mania ZIP mods (mod.ini + Data/).
   Native LogicFile/DLL mods require an engine build that exposes the RSDK mod API.
*/
(function () {
  "use strict";

  var DB_NAME = "sonic-mania-web-mods-v1";
  var DB_VERSION = 1;
  var STORE_NAME = "installed";
  var MAX_ARCHIVE_SIZE = 100 * 1024 * 1024;
  var MAX_EXTRACTED_SIZE = 256 * 1024 * 1024;
  var dbPromise = null;
  var statusNode = null;
  var listNode = null;
  var overlayNode = null;

  function openDatabase() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!window.indexedDB) {
        reject(new Error("This browser does not support local mod storage."));
        return;
      }
      var request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error("Could not open mod storage.")); };
    });
    return dbPromise;
  }

  function withStore(mode, callback) {
    return openDatabase().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_NAME, mode);
        var request;
        try { request = callback(tx.objectStore(STORE_NAME)); }
        catch (error) { reject(error); return; }
        tx.oncomplete = function () { resolve(request && request.result); };
        tx.onerror = function () { reject(tx.error || new Error("Mod storage failed.")); };
        tx.onabort = function () { reject(tx.error || new Error("Mod storage was interrupted.")); };
      });
    });
  }

  function getAllMods() {
    return withStore("readonly", function (store) { return store.getAll(); });
  }

  function saveMod(mod) {
    return withStore("readwrite", function (store) { return store.put(mod); });
  }

  function removeMod(id) {
    return withStore("readwrite", function (store) { return store.delete(id); });
  }

  function makeId(value) {
    var id = String(value || "sonic-mania-mod")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    return id || "sonic-mania-mod";
  }

  function safeArchivePath(path) {
    if (!path || path.indexOf("\\") !== -1 || path.charAt(0) === "/") return false;
    var parts = path.split("/");
    return parts.every(function (part) {
      return part && part !== "." && part !== ".." && !/^[a-z]:$/i.test(part);
    });
  }

  function parseIni(source) {
    var result = {};
    String(source || "").replace(/^\uFEFF/, "").split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line || line.charAt(0) === ";" || line.charAt(0) === "#" || /^\[/.test(line)) return;
      var split = line.indexOf("=");
      if (split < 1) return;
      result[line.slice(0, split).trim().toLowerCase()] = line.slice(split + 1).trim();
    });
    return result;
  }

  function findModRoot(paths, iniPath) {
    var root = iniPath.slice(0, iniPath.lastIndexOf("/") + 1);
    var relative = paths.filter(function (path) { return path.indexOf(root) === 0; })
      .map(function (path) { return path.slice(root.length); });
    var hasData = relative.some(function (path) { return /^data\//i.test(path); });
    if (!hasData) throw new Error("The ZIP contains mod.ini, but no Data/ folder. Start with a standard Sonic Mania data mod.");
    return { root: root, files: relative };
  }

  function readZip(file) {
    if (!window.JSZip) return Promise.reject(new Error("ZIP support did not load. Refresh the game and try again."));
    if (file.size > MAX_ARCHIVE_SIZE) return Promise.reject(new Error("ZIP files must be 100 MB or smaller."));
    return file.arrayBuffer().then(function (buffer) {
      return JSZip.loadAsync(buffer, { checkCRC32: true });
    }).then(function (zip) {
      var paths = Object.keys(zip.files).filter(function (path) {
        return !zip.files[path].dir;
      });
      var unsafe = paths.find(function (path) { return !safeArchivePath(path); });
      if (unsafe) throw new Error("Unsafe path in ZIP: " + unsafe);
      var total = 0;
      paths.forEach(function (path) { total += zip.files[path]._data && zip.files[path]._data.uncompressedSize || 0; });
      if (total > MAX_EXTRACTED_SIZE) throw new Error("The extracted mod is larger than the 256 MB limit.");
      var iniPath = paths.find(function (path) { return /(^|\/)mod\.ini$/i.test(path); });
      if (!iniPath) throw new Error("This is not a standard Sonic Mania mod ZIP: mod.ini was not found.");
      var rootInfo = findModRoot(paths, iniPath);
      var dataPaths = rootInfo.files.filter(function (path) { return /^data\//i.test(path); });
      if (!dataPaths.length) throw new Error("No files were found inside the mod's Data/ folder.");

      return Promise.all([
        zip.files[iniPath].async("string"),
        Promise.all(dataPaths.map(function (relativePath) {
          var archivePath = rootInfo.root + relativePath;
          return zip.files[archivePath].async("uint8array").then(function (bytes) {
            return { path: relativePath, bytes: bytes };
          });
        }))
      ]).then(function (parts) {
        var ini = parseIni(parts[0]);
        var name = ini.name || file.name.replace(/\.zip$/i, "");
        var dataFiles = parts[1].map(function (entry) {
          return {
            path: entry.path.replace(/^data\//i, ""),
            bytes: entry.bytes
          };
        });
        return {
          id: makeId(ini.modid || name) + "-" + makeId(file.name).slice(-12),
          name: name,
          author: ini.author || "Unknown",
          version: ini.version || "Unspecified",
          description: ini.description || "Sonic Mania data mod",
          targetVersion: ini.targetversion || "",
          sourceFile: file.name,
          enabled: false,
          installedAt: Date.now(),
          files: dataFiles,
          fileCount: dataFiles.length,
          unsupported: {
            logicFile: ini.logicfile || "",
            dllFile: ini.dllfile || ""
          }
        };
      });
    });
  }

  function importMod(file) {
    if (!file || !/\.zip$/i.test(file.name)) {
      return Promise.reject(new Error("Choose a Sonic Mania .zip mod."));
    }
    return readZip(file).then(function (mod) {
      return getAllMods().then(function (mods) {
        var duplicate = mods.find(function (item) { return item.id === mod.id; });
        if (duplicate) mod.id += "-" + Date.now().toString(36);
        return saveMod(mod);
      }).then(function () { return mod; });
    });
  }

  function setStatus(message, isError) {
    if (!statusNode) return;
    statusNode.textContent = message || "";
    statusNode.classList.toggle("sm-status-error", !!isError);
  }

  function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(text, className, onClick) {
    var node = element("button", className || "sm-button", text);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  }

  function renderMods(mods) {
    listNode.textContent = "";
    if (!mods.length) {
      listNode.appendChild(element("div", "sm-empty", "No mods installed yet. Import a Sonic Mania ZIP to get started."));
      return;
    }
    mods.sort(function (a, b) { return b.installedAt - a.installedAt; });
    mods.forEach(function (mod) {
      var card = element("article", "sm-mod-card");
      var info = element("div", "sm-mod-info");
      var title = element("div", "sm-mod-title");
      title.appendChild(element("strong", "", mod.name));
      title.appendChild(element("span", mod.enabled ? "sm-pill sm-pill-on" : "sm-pill", mod.enabled ? "ENABLED" : "DISABLED"));
      info.appendChild(title);
      info.appendChild(element("div", "sm-mod-meta", "By " + mod.author + " · v" + mod.version + " · " + mod.fileCount + " asset files"));
      if (mod.description) info.appendChild(element("p", "sm-mod-description", mod.description));
      if (mod.unsupported && (mod.unsupported.logicFile || mod.unsupported.dllFile)) {
        info.appendChild(element("p", "sm-mod-warning", "This mod includes native code (" +
          [mod.unsupported.logicFile, mod.unsupported.dllFile].filter(Boolean).join(", ") +
          "). The current browser engine cannot run those files."));
      }
      var actions = element("div", "sm-mod-actions");
      actions.appendChild(button(mod.enabled ? "Disable" : "Enable", "sm-button", function () {
        mod.enabled = !mod.enabled;
        saveMod(mod).then(refreshList).then(function () {
          setStatus("Saved. Reload the game to apply mod changes.");
        }).catch(function (error) { setStatus(error.message, true); });
      }));
      actions.appendChild(button("Remove", "sm-button sm-button-danger", function () {
        if (!window.confirm("Remove " + mod.name + " from this browser?")) return;
        removeMod(mod.id).then(refreshList).then(function () {
          setStatus("Mod removed.");
        }).catch(function (error) { setStatus(error.message, true); });
      }));
      card.appendChild(info);
      card.appendChild(actions);
      listNode.appendChild(card);
    });
  }

  function refreshList() {
    return getAllMods().then(function (mods) {
      renderMods(mods);
      return mods;
    });
  }

  function addStyles() {
    if (document.getElementById("sm-mod-manager-style")) return;
    var style = element("style");
    style.id = "sm-mod-manager-style";
    style.textContent = [
      "#sm-mod-open{margin-top:8px}",
      "#sm-mod-overlay{position:fixed;inset:0;z-index:6000;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.82);font-family:Inter,Arial,sans-serif;color:#f4f7fb;text-align:left}",
      "#sm-mod-overlay.is-open{display:flex}",
      ".sm-mod-window{width:min(760px,100%);max-height:min(88vh,850px);overflow:auto;background:#101923;border:1px solid #315b43;border-radius:14px;box-shadow:0 24px 80px #000;padding:20px}",
      ".sm-mod-header{display:flex;justify-content:space-between;align-items:center;gap:12px}",
      ".sm-mod-header h2{font-size:22px;font-weight:900;margin:0}",
      ".sm-mod-subtitle{font-size:13px;line-height:1.5;color:#b8c9bd;margin:8px 0 16px}",
      ".sm-mod-toolbar{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px}",
      ".sm-button,.sm-import-label{display:inline-flex;align-items:center;justify-content:center;border:1px solid #427a55;background:#1c3928;color:#fff;border-radius:8px;padding:9px 12px;font:700 13px Inter,Arial,sans-serif;cursor:pointer}",
      ".sm-button:hover,.sm-import-label:hover{background:#285237;border-color:#66a879}",
      ".sm-import-label input{display:none}",
      ".sm-button-danger{border-color:#75444a;background:#3a2024}",
      ".sm-mod-list{display:grid;gap:9px}",
      ".sm-mod-card{display:flex;justify-content:space-between;align-items:center;gap:14px;padding:13px;background:#17231c;border:1px solid #2b4433;border-radius:10px}",
      ".sm-mod-info{min-width:0;flex:1}",
      ".sm-mod-title{display:flex;align-items:center;flex-wrap:wrap;gap:9px;font-size:15px}",
      ".sm-pill{font-size:10px;font-weight:900;letter-spacing:.06em;padding:3px 7px;border-radius:20px;background:#343b36;color:#c7d0c9}",
      ".sm-pill-on{background:#174b2c;color:#a7f0bb}",
      ".sm-mod-meta,.sm-mod-description,.sm-mod-warning{font-size:12px;line-height:1.5;color:#afc0b4;margin:5px 0 0;overflow-wrap:anywhere}",
      ".sm-mod-warning{color:#ffd28a}",
      ".sm-mod-actions{display:flex;gap:6px;flex-shrink:0}",
      ".sm-empty{padding:22px;text-align:center;color:#b8c9bd;background:#17231c;border:1px dashed #385342;border-radius:10px;font-size:13px}",
      "#sm-mod-status{min-height:18px;margin:12px 0 0;color:#a9e8b8;font-size:12px;line-height:1.5}",
      "#sm-mod-status.sm-status-error{color:#ff9e9e}",
      ".sm-mod-footer{font-size:11px;line-height:1.5;color:#879b8d;margin:12px 0 0}",
      "@media(max-width:560px){.sm-mod-window{padding:14px}.sm-mod-header h2{font-size:18px}.sm-mod-card{align-items:flex-start;flex-direction:column;width:100%}.sm-mod-actions{width:100%}.sm-mod-actions button{flex:1}}"
    ].join("\n");
    document.head.appendChild(style);
  }

  function buildManager() {
    if (document.getElementById("sm-mod-open")) return;
    addStyles();

    var controls = document.querySelector(".control-panel");
    if (!controls) {
      console.warn("[Sonic Mania Mods] Control panel not found; manager button was not added.");
      return;
    }

    var openButton = button("Mods", "game-btn", showManager);
    openButton.id = "sm-mod-open";
    controls.appendChild(openButton);

    overlayNode = element("div");
    overlayNode.id = "sm-mod-overlay";
    var dialog = element("section", "sm-mod-window");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "sm-mod-heading");

    var header = element("div", "sm-mod-header");
    var heading = element("h2", "", "SONIC MANIA · MODS");
    heading.id = "sm-mod-heading";
    header.appendChild(heading);
    header.appendChild(button("Close", "sm-button", hideManager));
    dialog.appendChild(header);
    dialog.appendChild(element("p", "sm-mod-subtitle",
      "Install standard Sonic Mania data mods from ZIP files. Your collection is saved in this browser. Enable or disable mods, then reload the game to apply changes."));

    var toolbar = element("div", "sm-mod-toolbar");
    var importLabel = element("label", "sm-import-label", "＋ Import ZIP");
    var fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = ".zip,application/zip";
    importLabel.appendChild(fileInput);
    toolbar.appendChild(importLabel);
    toolbar.appendChild(button("Refresh", "sm-button", function () {
      refreshList().catch(function (error) { setStatus(error.message, true); });
    }));
    dialog.appendChild(toolbar);

    listNode = element("div", "sm-mod-list");
    dialog.appendChild(listNode);
    statusNode = element("p");
    statusNode.id = "sm-mod-status";
    dialog.appendChild(statusNode);
    dialog.appendChild(element("p", "sm-mod-footer",
      "This first version targets asset-only mods. Mods that require LogicFile, DLLFile, or native GameAPI code need a compatible RSDK engine build; they cannot be made compatible by a browser UI alone. Only install ZIP files from creators you trust."));
    overlayNode.appendChild(dialog);
    document.body.appendChild(overlayNode);

    fileInput.addEventListener("change", function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      setStatus("Reading " + file.name + "…");
      importMod(file).then(function (mod) {
        setStatus("Installed " + mod.name + ". Enable it, then reload the game.");
        return refreshList();
      }).catch(function (error) {
        setStatus("Import failed: " + error.message, true);
      }).finally(function () { fileInput.value = ""; });
    });

    overlayNode.addEventListener("click", function (event) {
      if (event.target === overlayNode) hideManager();
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && overlayNode.classList.contains("is-open")) hideManager();
    });

    refreshList().catch(function (error) { setStatus("Storage error: " + error.message, true); });
  }

  function showManager() {
    if (!overlayNode) return;
    overlayNode.classList.add("is-open");
    refreshList().catch(function (error) { setStatus(error.message, true); });
  }

  function hideManager() {
    if (overlayNode) overlayNode.classList.remove("is-open");
  }

  function applyEnabledAssets() {
    return getAllMods().then(function (mods) {
      var enabled = mods.filter(function (mod) { return mod.enabled; })
        .sort(function (a, b) { return a.installedAt - b.installedAt; });
      if (!enabled.length) return;

      var fs = window.FS || (window.Module && window.Module.FS);
      if (!fs || typeof fs.writeFile !== "function") {
        throw new Error("The game filesystem is not ready; asset mods were not applied.");
      }

      enabled.forEach(function (mod) {
        (mod.files || []).forEach(function (file) {
          if (!file.path || !safeArchivePath(file.path)) return;
          var destination = "/" + file.path;
          var parent = destination.slice(0, destination.lastIndexOf("/"));
          if (parent && parent !== "/" && typeof fs.mkdirTree === "function") fs.mkdirTree(parent);
          fs.writeFile(destination, file.bytes);
        });
      });
      console.info("[Sonic Mania Mods] Applied asset files from " + enabled.length + " enabled mod(s).");
    });
  }

  function installEngineHook() {
    if (!window.Module) {
      console.warn("[Sonic Mania Mods] Emscripten Module was not found; asset injection is unavailable.");
      return;
    }
    Module.preRun = Module.preRun || [];
    Module.preRun.push(function () {
      var module = window.Module;
      var addDependency = module.addRunDependency || window.addRunDependency;
      var removeDependency = module.removeRunDependency || window.removeRunDependency;
      var dependency = "sonic-mania-browser-mods";
      var hasDependency = typeof addDependency === "function" && typeof removeDependency === "function";
      if (hasDependency) addDependency.call(module, dependency);

      var started = Date.now();
      function waitForFilesystem() {
        var fs = window.FS || module.FS;
        var ready = !!(fs && typeof fs.writeFile === "function" && typeof fs.mkdirTree === "function");
        if (ready) {
          applyEnabledAssets().catch(function (error) {
            console.error("[Sonic Mania Mods] Asset injection failed:", error);
          }).finally(function () {
            if (hasDependency) removeDependency.call(module, dependency);
          });
          return;
        }
        if (Date.now() - started > 30000) {
          console.warn("[Sonic Mania Mods] Filesystem did not become ready; skipping asset injection.");
          if (hasDependency) removeDependency.call(module, dependency);
          return;
        }
        setTimeout(waitForFilesystem, 50);
      }
      waitForFilesystem();
    });
  }

  installEngineHook();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", buildManager, { once: true });
  } else {
    buildManager();
  }
})();
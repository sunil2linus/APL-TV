/* ============================================================
   vod.js: Movies and Series.
   Split-pane layout matching Live TV across TV, Mobile Landscape, and Portrait:
   - Left vertical Categories sidebar (New, Top Rated, My List, Recently Watched,
     All, provider categories with Hold-OK / touch press-and-hold drag reordering,
     and TMDB genres)
   - Right pane with Category header + Sort control and adaptive poster grid
   - Portrait mode: full-width categories pane at bottom; choosing a category
     slides into a 28%/72% split highlighting the selected category on the left
     and showing the full poster grid on the right.
   Strict ES5 only.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data, S = TV.smart;

    function make(kind, viewId) {
        var root, splitEl, catBox, mainEl, headEl, backBtn, sortBtn, gridClip, grid, catVList;
        var cats = [], catIndex = 0, catId = null, zone = "grid", visible = false, loadTimer = null, dirty = true;
        var genreList = null, coverStale = false, subOpen = false;
        var movingCat = false, moveBackup = null;
        var catHoldTimer = null, catHoldX = 0, catHoldY = 0, catHoldIdx = -1;
        var catDragActive = false, catDragLastY = 0, catDragAccum = 0, catDragMoved = false, catHoldJustStarted = false, catHoldConsumedAt = 0;
        var SORTS = [["default", T("Default Order")], ["added", T("Recently Added")], ["az", T("A to Z")], ["year", T("Year, Newest First")], ["rating", T("Rating, Best First")]];
        var key = kind === "movies" ? "movies" : "series";

        function isPortrait() { return !!(document.body && document.body.classList.contains("is-portrait")); }

        function build() {
            root = TV.$(viewId);
            root.innerHTML = "";
            splitEl = el("div", "vodsplit");
            catBox = el("div", "vodsplit__cats");
            mainEl = el("div", "vodsplit__main");
            headEl = el("div", "vodsplit__head");
            backBtn = el("div", "vodsplit__back");
            backBtn.setAttribute("role", "button");
            backBtn.addEventListener("click", function (ev) {
                ev.stopPropagation();
                if (isPortrait() && subOpen) setSub(false);
            });
            sortBtn = el("div", "vodsplit__sort");
            sortBtn.setAttribute("role", "button");
            sortBtn.addEventListener("click", function (ev) {
                ev.stopPropagation();
                chooseSort();
            });
            headEl.appendChild(backBtn);
            headEl.appendChild(sortBtn);
            gridClip = el("div", "vod__grid");
            mainEl.appendChild(headEl);
            mainEl.appendChild(gridClip);
            splitEl.appendChild(catBox);
            splitEl.appendChild(mainEl);
            root.appendChild(splitEl);

            catVList = new TV.VList({
                clip: catBox, rowH: 68, viewH: 900, render: renderCatRow,
                onFocus: function (i) {
                    if (movingCat) return;
                    if (i >= 0 && i < cats.length && catIndex !== i) {
                        catIndex = i;
                        clearTimeout(loadTimer);
                        loadTimer = setTimeout(function () {
                            if (cats[catIndex] && cats[catIndex].id !== catId) load(cats[catIndex].id);
                        }, 180);
                    }
                }
            });

            grid = new TV.Grid({
                clip: gridClip, cols: 6, cw: 256, ch: 444, viewH: 820, autoCols: true,
                make: TV.card.poster,
                onFocus: function () {}
            });

            // Touch press-and-hold category reordering (Mobile Landscape & Portrait)
            function findCatRow(node) {
                while (node && node !== catBox && node.nodeType === 1) {
                    if (node.classList && node.classList.contains("vodsplit__cat")) return node;
                    node = node.parentNode;
                }
                return null;
            }
            catBox.addEventListener("touchstart", function (ev) {
                clearCatHold();
                if (!ev.touches || ev.touches.length !== 1) { catDragActive = false; return; }
                var t = ev.touches[0];
                if (movingCat) {
                    catDragActive = true;
                    catDragLastY = t.clientY;
                    catDragAccum = 0;
                    catDragMoved = false;
                    return;
                }
                var row = findCatRow(ev.target);
                if (!row || typeof row._idx !== "number") return;
                var targetIdx = row._idx;
                var cat = cats[targetIdx];
                if (!cat || !cat.kind) return;
                catHoldX = t.clientX;
                catHoldY = t.clientY;
                catHoldIdx = targetIdx;
                catHoldTimer = setTimeout(function () {
                    catHoldTimer = null;
                    if (!visible || movingCat) return;
                    var c2 = cats[catHoldIdx];
                    if (!c2 || !c2.kind) return;
                    zone = "cats";
                    catIndex = catHoldIdx;
                    if (catVList) catVList.focus(catIndex, true);
                    startCatMove(true);
                    catDragActive = true;
                    catDragLastY = catHoldY;
                    catDragAccum = 0;
                    catDragMoved = false;
                    catHoldJustStarted = true;
                    catHoldConsumedAt = Date.now();
                }, 450);
            }, { passive: true });
            catBox.addEventListener("touchmove", function (ev) {
                if (!ev.touches || ev.touches.length !== 1) return;
                var t = ev.touches[0];
                if (catHoldTimer) {
                    if (Math.abs(t.clientX - catHoldX) > 10 || Math.abs(t.clientY - catHoldY) > 10) {
                        clearCatHold();
                    } else {
                        catHoldY = t.clientY;
                    }
                }
                if (movingCat && catDragActive) {
                    if (ev.cancelable) ev.preventDefault();
                    ev.stopPropagation();
                    var dy = t.clientY - catDragLastY;
                    catDragLastY = t.clientY;
                    catDragAccum += dy;
                    var stepPx = (catVList && catVList.rowH) ? Math.round(catVList.rowH * 0.72) : 48;
                    if (Math.abs(catDragAccum) >= 10) catDragMoved = true;
                    while (catDragAccum <= -stepPx) {
                        catDragAccum += stepPx;
                        catDragMoved = true;
                        stepCatMove(-1);
                    }
                    while (catDragAccum >= stepPx) {
                        catDragAccum -= stepPx;
                        catDragMoved = true;
                        stepCatMove(1);
                    }
                }
            }, { passive: false });
            function endCatTouch() {
                clearCatHold();
                if (movingCat && catDragActive) {
                    catDragActive = false;
                    if (catHoldJustStarted || catDragMoved) {
                        catHoldConsumedAt = Date.now();
                        catHoldJustStarted = false;
                        catDragMoved = false;
                    }
                }
            }
            catBox.addEventListener("touchend", endCatTouch, { passive: true });
            catBox.addEventListener("touchcancel", endCatTouch, { passive: true });
            document.addEventListener("click", function (ev) {
                if (!visible || !movingCat) return;
                if (Date.now() - catHoldConsumedAt < 250) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    return;
                }
                ev.preventDefault();
                ev.stopPropagation();
                saveCatMove();
            }, true);
        }

        function setSub(open) {
            subOpen = !!open;
            if (splitEl) splitEl.classList.toggle("has-sub", subOpen);
            if (subOpen && catVList) {
                catVList.focus(catIndex, true);
                setTimeout(function () { if (grid && visible) grid.relayout(); }, 260);
            }
        }

        function renderCatRow(c, i) {
            var isMov = movingCat && i === catIndex;
            var isCur = c.id === catId;
            var r = el("div", "vodsplit__cat" + (isCur ? " is-current" : "") + (isMov ? " is-moving" : ""));
            var ic = isMov ? "<span style='font-size:22px;font-weight:800'>↕</span>"
                : c.id === "mylist" ? TV.icon("star", 20)
                : c.isGenre ? TV.icon("list", 18) : "";
            r.innerHTML = (ic ? "<span class='vodsplit__catic'>" + ic + "</span>" : "") +
                "<span class='vodsplit__catname'>" + (c.tag ? "<span class='lrow__flag'>" + esc(c.tag) + "</span>" : "") + esc(c.name) + "</span>" +
                (c.count ? "<span class='vodsplit__catn'>" + esc(String(c.count)) + "</span>" : "") +
                "<span class='vodsplit__catchev'>›</span>";
            r.addEventListener("click", function (ev) {
                ev.stopPropagation();
                if (movingCat) { saveCatMove(); return; }
                if (isPortrait() && subOpen && i === catIndex) {
                    setSub(false);
                    return;
                }
                clearTimeout(loadTimer);
                catIndex = i;
                if (catVList) catVList.focus(i, true);
                load(c.id);
                if (isPortrait()) setSub(true);
            });
            return r;
        }

        function buildCats() {
            var cat = D.catalog();
            var list = [
                { id: "recent", name: T("New") },
                { id: "top", name: T("Top Rated") },
                { id: "mylist", name: T("My List") }
            ];
            if (D.recentlyWatched(key).length) list.push({ id: "watched", name: T("Recently Watched") });
            var total = cat && cat[key] && cat[key].items ? cat[key].items.length : 0;
            list.push({ id: "all", name: T("All"), count: total });
            if (cat && cat[key] && cat[key].cats) {
                cat[key].cats.forEach(function (c) {
                    if (!c || c.off || !c.name) return;
                    list.push(c);
                });
            }
            if (genreList && genreList.length) {
                genreList.forEach(function (g) {
                    list.push({ id: "g:" + g.id, name: g.name, isGenre: true });
                });
            } else if (!genreList) {
                TV.meta.genres(kind === "movies" ? "movie" : "tv").then(function (l) {
                    genreList = l || [];
                    if (visible) { buildCats(); syncCatList(); paintFocus(); }
                });
            }
            cats = list;
        }

        function findCatIndex(id) {
            for (var i = 0; i < cats.length; i++) if (cats[i].id === id) return i;
            return 0;
        }

        function syncCatList() {
            if (!catVList) return;
            catIndex = Math.max(0, Math.min(cats.length - 1, findCatIndex(catId || (cats[catIndex] && cats[catIndex].id) || "recent")));
            catVList.set(cats, catIndex);
            catVList.setActive(zone === "cats" && TV.shell.focusOn() === "view");
        }

        function movableBounds() {
            var minI = -1, maxI = -1;
            for (var i = 0; i < cats.length; i++) {
                if (cats[i] && cats[i].kind) {
                    if (minI < 0) minI = i;
                    maxI = i;
                }
            }
            return { min: minI, max: maxI };
        }
        function clearCatHold() {
            if (catHoldTimer) { clearTimeout(catHoldTimer); catHoldTimer = null; }
            catHoldIdx = -1;
        }
        function startCatMove(fromTouch) {
            var c = cats[catIndex];
            if (!c || !c.kind) return;
            movingCat = true;
            moveBackup = { cats: cats.slice(), idx: catIndex };
            if (catBox) catBox.classList.add("is-moving-cat");
            if (catVList) { catVList.refresh(); catVList.setActive(true); }
            TV.sound.tick();
            TV.toast(fromTouch ? "Drag ▲ ▼ to move · Tap anywhere to set" : "Move with ▲ ▼ · OK to save · Back to cancel");
        }
        function stepCatMove(delta) {
            var b = movableBounds();
            if (b.min < 0) return;
            var next = catIndex + delta;
            if (next < b.min || next > b.max) { TV.sound.edge(); return; }
            var tmp = cats[catIndex];
            cats[catIndex] = cats[next];
            cats[next] = tmp;
            catIndex = next;
            TV.sound.tick();
            if (catVList) {
                catVList.set(cats, catIndex);
                catVList.setActive(true);
            }
        }
        function saveCatMove() {
            clearCatHold();
            catDragActive = false;
            catDragMoved = false;
            catHoldJustStarted = false;
            movingCat = false;
            moveBackup = null;
            if (catBox) catBox.classList.remove("is-moving-cat");
            var ord = TV.pref("catOrder") || {}, newOrd = {};
            ["live", "movies", "series"].forEach(function (k) { newOrd[k] = ord[k] || []; });
            newOrd[key] = cats.filter(function (c) { return c && c.kind; }).map(function (c) { return c.kind + ":" + (c.raw || c.name); });
            TV.setPref("catOrder", newOrd);
            var keepId = cats[catIndex] && cats[catIndex].id;
            if (D.rebuild) D.rebuild();
            buildCats();
            if (keepId) catIndex = findCatIndex(keepId);
            if (catVList) { catVList.set(cats, catIndex); catVList.setActive(zone === "cats"); }
            if (keepId && keepId !== catId) load(keepId);
            paintFocus();
            TV.toast("Category order saved");
        }
        function cancelCatMove() {
            clearCatHold();
            catDragActive = false;
            catDragMoved = false;
            catHoldJustStarted = false;
            if (!movingCat) return;
            movingCat = false;
            if (catBox) catBox.classList.remove("is-moving-cat");
            if (moveBackup) { cats = moveBackup.cats; catIndex = moveBackup.idx; moveBackup = null; }
            if (catVList) { catVList.set(cats, catIndex); catVList.setActive(zone === "cats"); }
            paintFocus();
            TV.toast("Cancelled");
        }

        function sortNow() {
            var map = TV.pref(key + "CatSort") || {};
            var s = (catId && map[catId]) || TV.pref(key + "Sort");
            return s && s !== "default" ? s : "default";
        }
        function sorted(list) {
            var how = sortNow();
            if (how === "default" || list.length < 2) return list;
            var rows = list.map(function (x, i) {
                var v;
                if (how === "az") v = S.fold(x.title || x.name);
                else if (how === "year") v = x.year || (TV.meta.known(x) || {}).year || 0;
                else if (how === "rating") {
                    if (TV.meta && TV.meta.combinedScore) v = TV.meta.combinedScore(x);
                    else { var m = TV.meta.known(x); v = (m && parseFloat(m.imdb)) || x.rating || 0; }
                }
                else v = x.added || 0;
                return { x: x, v: v, i: i };
            });
            rows.sort(how === "az" ? function (a, b) { return a.v < b.v ? -1 : a.v > b.v ? 1 : a.i - b.i; }
                                   : function (a, b) { return (b.v - a.v) || (a.i - b.i); });
            if (how === "rating" && TV.mdblist && TV.mdblist.configured && TV.mdblist.configured() && TV.mdblist.fetchBatch) {
                var wantCat = catId;
                TV.mdblist.fetchBatch(list.slice(0, 200)).then(function (changed) {
                    if (changed && visible && catId === wantCat && sortNow() === "rating") load(catId, true);
                });
            }
            return rows.map(function (r) { return r.x; });
        }
        function chooseSort() {
            var cur = sortNow();
            TV.menu(T("Sort By"), SORTS.map(function (s) {
                return { label: s[1], check: s[0] === cur, run: function () {
                    var map = TV.pref(key + "CatSort") || {}, nextMap = {};
                    Object.keys(map).forEach(function (k) { nextMap[k] = map[k]; });
                    if (catId) nextMap[catId] = s[0];
                    TV.setPref(key + "CatSort", nextMap);
                    TV.setPref(key + "Sort", s[0]);
                    paintHead();
                    load(catId, false);
                    if (grid && grid.setScrollPx) grid.setScrollPx(0);
                    paintFocus();
                } };
            }));
        }

        function paintHead(itemCount) {
            if (!backBtn || !sortBtn) return;
            var c = cats[findCatIndex(catId)] || cats[catIndex];
            var cnt = typeof itemCount === "number" ? itemCount : (grid && grid.items ? grid.items.length : 0);
            backBtn.innerHTML = "<span class='vodsplit__backchev'>‹</span><span class='vodsplit__title'>" + esc(c ? c.name : T("Categories")) + "</span>" +
                (cnt ? "<span class='vodsplit__cnt'>" + esc(String(cnt)) + "</span>" : "");
            var sort = sortNow();
            var sortName = sort === "default" ? T("Sort") : (SORTS.filter(function (s) { return s[0] === sort; })[0] || [0, T("Sort")])[1];
            sortBtn.className = "vodsplit__sort" + (sort !== "default" ? " is-on" : "") + (zone === "sort" && TV.shell.focusOn() === "view" ? " is-focused" : "");
            sortBtn.innerHTML = TV.icon("sort", 20) + "<span>" + esc(sortName) + "</span>";
        }

        function paintFocus() {
            var inView = TV.shell.focusOn() === "view";
            if (catVList) {
                catVList.setActive(zone === "cats" && inView);
                for (var k in catVList.rows) {
                    var idx = +k, r = catVList.rows[k];
                    if (r && cats[idx]) r.classList.toggle("is-current", cats[idx].id === catId);
                }
            }
            if (grid) grid.setActive(zone === "grid" && inView);
            paintHead();
        }

        function waiting(id) {
            if (String(id).indexOf("g:") === 0) return !D.genreReady(key, id.slice(2));
            return id === "top" && !D.topReady(key);
        }

        function load(id, keep) {
            keep = keep && id === catId && grid && grid.items.length;
            catId = id;
            TV.setPref(key + "Cat", id);
            catIndex = findCatIndex(id);
            var items = sorted(D.itemsIn(key, id));
            if (keep) grid.update(items); else grid.set(items, 0);
            if (!items.length) {
                gridClip.querySelector(".vod__gridin").innerHTML = "<div class='empty' style='top:120px;left:0;right:0;width:100%'><div class='empty__text'>" +
                    esc(emptyText(id)) + "</div></div>";
            }
            paintHead(items.length);
            paintFocus();
        }

        function emptyText(id) {
            if (id === "mylist") return T("Nothing here yet: hold OK on a title to add it to My List.");
            if (id === "watched") return T("What you watch will appear here.");
            var cat = D.catalog();
            if (cat && !cat[key].items.length) return kind === "movies" ? T("No movies came from your playlists yet. APL TV asks your provider again by itself.") : T("No series came from your playlists yet. APL TV asks your provider again by itself.");
            if (waiting(id)) return T("Finding these titles in your catalog…");
            return D.offCats() ? T("Nothing here. Some countries or categories are hidden: Settings, Countries and Categories.") : T("Nothing here.");
        }

        var refreshJob = null;
        function refreshSoon() {
            TV.uncalm(refreshJob);
            refreshJob = TV.calm(function () {
                if (!visible) { dirty = true; return; }
                if (!grid.items.length) { load(catId); return; }
                var items = sorted(D.itemsIn(key, catId));
                grid.update(items);
                paintHead(items.length);
            }, 1200);
        }

        function render(keep) {
            dirty = false;
            if (!D.catalog() || !D.sources().length) {
                cats = [];
                if (catVList) catVList.set([], 0);
                grid.set([], 0);
                var gIn = gridClip.querySelector(".vod__gridin");
                gIn.innerHTML = "<div class='empty' style='top:120px;left:0;right:0;width:100%'><div class='empty__title'>" + esc(T("No playlist yet")) +
                    "</div><div class='empty__text'>" + esc(T("Add one in Settings.")) + "</div></div>";
                if (TV.settings && TV.settings.openAddPlaylist) {
                    var ab = el("div", "btn btn--primary", esc(T("Add a Playlist")));
                    ab.addEventListener("click", function () { TV.settings.openAddPlaylist(); });
                    gIn.querySelector(".empty").appendChild(ab);
                }
                return;
            }
            buildCats();
            var want = TV.pref(key + "Cat") || "recent";
            var idx = findCatIndex(want);
            if (!cats[idx] || cats[idx].id !== want) want = "recent";
            catId = want;
            syncCatList();
            load(want, keep);
        }

        var view = {
            show: function () {
                if (!root) build();
                visible = true;
                if (dirty) render(true);
                else {
                    if (coverStale) grid.refreshCard(grid.index);
                    grid.refit();
                    paintFocus();
                }
                coverStale = false;
                TV.bg("", "dark");
            },
            hide: function () {
                visible = false;
                if (movingCat) cancelCatMove();
                clearTimeout(loadTimer);
                TV.meta.clearQueue();
                TV.$("bg").classList.remove("is-dark");
            },
            enter: function () {
                zone = grid && grid.items.length ? "grid" : "cats";
                paintFocus();
            },
            backHandled: function () {
                if (movingCat) { cancelCatMove(); return true; }
                if (isPortrait() && subOpen) { setSub(false); return true; }
                if (document.body.classList.contains("is-mobile")) return false;      // no focus to step back through
                if (zone === "sort") { zone = "cats"; TV.sound.tick(); paintFocus(); return true; }
                if (zone === "grid") {
                    if (grid.index >= grid.cols) { grid.focus(0); TV.sound.tick(); return true; }
                    zone = "cats"; TV.sound.tick(); paintFocus(); return true;
                }
                return false;
            },
            blur: function () {
                if (grid) grid.setActive(false);
                if (catVList) catVList.setActive(false);
                paintHead();
            },
            key: function (code) {
                var K = TV.KEY;
                if (movingCat) {
                    if (code === K.UP) { stepCatMove(-1); return true; }
                    if (code === K.DOWN) { stepCatMove(1); return true; }
                    if (code === K.RIGHT) { saveCatMove(); return true; }
                    if (code === K.LEFT) {
                        var curC = cats[catIndex];
                        cancelCatMove();
                        if (curC && curC.kind) TV.categoryMenu(curC, function () {
                            buildCats(); syncCatList(); load(cats[findCatIndex(catId)] ? catId : "recent");
                        });
                        return true;
                    }
                    return true;
                }
                if (zone === "cats") {
                    if (code === K.UP) { if (!catVList.move(-1)) return false; return true; }
                    if (code === K.DOWN) { if (!catVList.move(1)) TV.sound.edge(); return true; }
                    if (code === K.RIGHT) {
                        clearTimeout(loadTimer);
                        if (cats[catIndex] && cats[catIndex].id !== catId) load(cats[catIndex].id);
                        if (grid.items.length) { zone = "grid"; TV.sound.tick(); paintFocus(); }
                        else { zone = "sort"; TV.sound.tick(); paintFocus(); }
                        return true;
                    }
                    if (code === K.LEFT) { TV.sound.edge(); return true; }
                    return true;
                }
                if (zone === "sort") {
                    if (code === K.UP) return false;
                    if (code === K.LEFT) { zone = "cats"; TV.sound.tick(); paintFocus(); return true; }
                    if (code === K.DOWN) {
                        if (grid.items.length) { zone = "grid"; TV.sound.tick(); paintFocus(); }
                        else TV.sound.edge();
                        return true;
                    }
                    if (code === K.RIGHT) { TV.sound.edge(); return true; }
                    return true;
                }
                var dir = { 37: "left", 38: "up", 39: "right", 40: "down" }[code];
                if (!dir) return false;
                if (!grid.move(dir)) {
                    if (dir === "left") { zone = "cats"; TV.sound.tick(); paintFocus(); }
                    else if (dir === "up") { zone = "sort"; TV.sound.tick(); paintFocus(); }
                    else TV.sound.edge();
                }
                return true;
            },
            ok: function () {
                if (movingCat) { saveCatMove(); return; }
                if (zone === "sort") { chooseSort(); return; }
                if (zone === "cats") {
                    clearTimeout(loadTimer);
                    if (cats[catIndex] && cats[catIndex].id !== catId) load(cats[catIndex].id);
                    if (isPortrait()) { setSub(true); return; }
                    if (grid.items.length) { zone = "grid"; paintFocus(); }
                    return;
                }
                var it = grid.current();
                if (it) TV.detail.open(it);
            },
            canHold: function () {
                if (zone === "grid") return !!grid.current();
                if (zone === "cats") return !!(cats[catIndex] && cats[catIndex].kind);
                return false;
            },
            longOk: function () {
                if (movingCat) { saveCatMove(); return; }
                if (zone === "cats" && cats[catIndex] && cats[catIndex].kind) {
                    startCatMove(false);
                    return;
                }
                var it = grid.current();
                if (it) TV.titleMenu(it, function () { load(catId, true); grid.refreshCard(grid.index); grid.draw(); });
            },
            invalidate: function () { dirty = true; if (visible) render(true); },
            onOrient: function (port) {
                if (!visible) return;
                if (port && !subOpen && grid && grid.items && grid.items.length) setSub(true);
                else if (grid) grid.relayout();
            }
        };
        D.onChange(function (w) {
            if (w === "catalog" || w === "hidden") view.invalidate();
            else if (w === "resume") { if (catId === "watched") dirty = true; else coverStale = true; }
            else if ((w === "top" && catId === "top") || (w === "genre" && String(catId).indexOf("g:") === 0)) { if (visible) refreshSoon(); else dirty = true; }
        });
        return view;
    }

    TV.views = TV.views || {};
    TV.views.movies = make("movies", "v-movies");
    TV.views.series = make("series", "v-series");
})(window);

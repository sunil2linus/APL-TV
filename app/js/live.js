/* ============================================================
   live.js: Live TV, in the style of the Apple TV app's live channels.
   The channel you are on plays FULL SCREEN behind the interface. Its
   programme is written in large at the top left (logo, title, time left,
   what comes next, plot). At the bottom, on clear glass: the categories
   (Favorites, Recent, All, then yours, your language first) and the
   channel cards, with what comes next on the channel below them.
   - ◀ ▶ channels, ▲ categories. Staying on a channel switches the picture
     behind to it; OK: full screen (the same stream, nothing restarts).
   - OK held: favorites, multiview, quality. Number keys: a channel number.
   ============================================================ */
(function (global) {
    "use strict";

    var TV = global.TV, el = TV.el, esc = TV.esc, T = TV.t, D = TV.data;
    var FULL = [0, 0, 1920, 1080];
    var root, hero, wait, chipStrip, cardsBox, nextBox, hint, cards, chipEls = [], cats = [], catIndex = 0, chipScroll = 0;
    var zone = "cards", playing = null, visible = false, built = false, previewTimer = null, chipTimer = null;
    var mLive = null, mStage = null, mVideo = null, mWait = null, mStageInfo = null, mRight = null, mCats = null, mSub = null, mSubHead = null, mList = null, mItems = [], mRendered = 0, mSubOpen = false;
    var tvLive = null, tvCatBox = null, tvChanBox = null, tvVideo = null, tvEpg = null, catVList = null, chanVList = null;
    var movingCat = false, moveBackup = null;
    var catHoldTimer = null, catHoldX = 0, catHoldY = 0, catHoldIdx = -1;
    var catDragActive = false, catDragLastY = 0, catDragAccum = 0, catDragMoved = false, catHoldJustStarted = false, catHoldConsumedAt = 0;
    function isMobileUi() { return !!(document.body && document.body.classList.contains("is-portrait")); }

    function previewRect() {
        if (TV.osd && TV.osd.isOpen && TV.osd.isOpen()) return FULL;
        var box = isMobileUi() ? (mVideo || mStage) : tvVideo;
        if (!box) return FULL;
        var r = box.getBoundingClientRect ? box.getBoundingClientRect() : null;
        var vw = (document.documentElement && document.documentElement.clientWidth) || 0;
        var vh = (document.documentElement && document.documentElement.clientHeight) || 0;
        if (!r || !vw || !vh || r.width < 40 || r.height < 40) return FULL;
        return [
            Math.max(0, Math.round(r.left * 1920 / vw)),
            Math.max(0, Math.round(r.top * 1080 / vh)),
            Math.min(1920, Math.round(r.width * 1920 / vw)),
            Math.min(1080, Math.round(r.height * 1080 / vh))
        ];
    }
    function syncMobileVideoRect() {
        if (!visible || !playing || (TV.osd && TV.osd.isOpen && TV.osd.isOpen())) return;
        if (TV.player && TV.player.setRect) TV.player.setRect(previewRect());
    }

    function renderTvCatRow(c, i) {
        var isMov = movingCat && (i + 1) === catIndex;
        var r = el("div", "tvlive__cat" + (isMov ? " is-moving" : ""));
        var ic = isMov ? "<span style='font-size:24px;font-weight:800'>↕</span>" : c.id === "fav" ? TV.icon("star", 22) : c.mine ? TV.icon("tv", 22) : "";
        r.innerHTML = (ic ? "<span class='tvlive__catic'>" + ic + "</span>" : "") +
            "<span class='tvlive__catname'>" + (c.tag ? "<span class='lrow__flag'>" + esc(c.tag) + "</span>" : "") + esc(c.name) + "</span>" +
            (c.count ? "<span class='tvlive__catn'>" + esc(String(c.count)) + "</span>" : "");
        r.addEventListener("click", function (ev) {
            ev.stopPropagation();
            if (movingCat) { saveCatMove(); return; }
            TV.live.selectCat(i + 1);
        });
        return r;
    }

    function firstMovableCat() {
        for (var i = 1; i < cats.length; i++) if (cats[i] && cats[i].kind) return i;
        return cats.length;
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
        if (tvCatBox) tvCatBox.classList.add("is-moving-cat");
        if (catVList) { catVList.refresh(); catVList.setActive(true); }
        TV.sound.tick();
        TV.toast(fromTouch ? "Drag ▲ ▼ to move · Tap anywhere to set" : "Move with ▲ ▼ · OK to save · Back to cancel");
    }
    function stepCatMove(delta) {
        var minI = firstMovableCat(), maxI = cats.length - 1;
        var next = catIndex + delta;
        if (next < minI || next > maxI) { TV.sound.edge(); return; }
        var tmp = cats[catIndex];
        cats[catIndex] = cats[next];
        cats[next] = tmp;
        catIndex = next;
        TV.sound.tick();
        if (catVList) {
            catVList.set(cats.slice(1), catIndex - 1);
            catVList.setActive(true);
        }
        renderMobileCats();
    }
    function saveCatMove() {
        clearCatHold();
        catDragActive = false;
        catDragMoved = false;
        catHoldJustStarted = false;
        movingCat = false;
        moveBackup = null;
        if (tvCatBox) tvCatBox.classList.remove("is-moving-cat");
        var ord = TV.pref("catOrder") || {}, newOrd = {};
        ["live", "movies", "series"].forEach(function (k) { newOrd[k] = ord[k] || []; });
        newOrd.live = cats.filter(function (c) { return c && c.kind; }).map(function (c) { return c.kind + ":" + (c.raw || c.name); });
        TV.setPref("catOrder", newOrd);
        var keepId = cats[catIndex] && cats[catIndex].id;
        if (D.rebuild) D.rebuild();
        cats = categories();
        if (keepId) for (var i = 1; i < cats.length; i++) if (cats[i].id === keepId) { catIndex = i; break; }
        buildChips();
        paintChips();
        loadCategory();
        TV.toast("Category order saved");
    }
    function cancelCatMove() {
        clearCatHold();
        catDragActive = false;
        catDragMoved = false;
        catHoldJustStarted = false;
        if (!movingCat) return;
        movingCat = false;
        if (tvCatBox) tvCatBox.classList.remove("is-moving-cat");
        if (moveBackup) { cats = moveBackup.cats; catIndex = moveBackup.idx; moveBackup = null; }
        buildChips();
        paintChips();
        TV.toast("Cancelled");
    }

    function renderTvChanRow(ch, idx) {
        if (!ch) return el("div", "tvlive__ch");
        var r = el("div", "tvlive__ch" + (playing && playing.id === ch.id ? " is-playing" : ""));
        r._chId = ch.id;
        r._ch = ch;
        var logo = el("div", "tvlive__logo");
        TV.logoBox(logo, ch);
        var body = el("div", "tvlive__chbody");
        body.innerHTML = "<div class='tvlive__chname'>" + esc(ch.name) +
            (ch.q && ch.q !== "SD" ? "<span class='tvlive__q'>" + esc(ch.q) + "</span>" : "") + "</div>" +
            "<div class='tvlive__chprog'></div><div class='bar tvlive__chbar'><i></i></div>";
        r.appendChild(logo);
        r.appendChild(body);
        var progEl = body.childNodes[1], barEl = body.childNodes[2], favEl = null, was = {};
        /* the guide's news and the clock: the programme, its progress, playing and favourite updated in place (1.5.0.4
           made every row of the list again at each refresh, logos included) */
        r._update = function () {
            var n = TV.epg.now(ch), cur = n && n.cur;
            var t = cur ? cur[2] : T("No information"), w = cur ? Math.round(TV.epg.progress(cur) * 100) : -1;
            if (was.t !== t) { was.t = t; progEl.textContent = t; }
            if (was.w !== w) { was.w = w; barEl.style.display = w < 0 ? "none" : ""; barEl.firstChild.style.width = Math.max(0, w) + "%"; }
            r.classList.toggle("is-playing", !!(playing && playing.id === ch.id));
            var fav = D.isFav(ch.id);
            if (fav && !favEl) { favEl = el("div", "tvlive__fav", TV.icon("star", 24)); r.appendChild(favEl); }
            else if (!fav && favEl) { r.removeChild(favEl); favEl = null; }
        };
        r._update();
        r.addEventListener("click", function (ev) {
            ev.stopPropagation();
            clearTimeout(previewTimer);
            zone = "cards";
            if (cards) cards.focus(idx, true);
            if (chanVList) chanVList.focus(idx, true);
            paintChips();
            if (playing && playing.id === ch.id) fullScreen(ch);
            else { playChannel(ch, previewRect()); updateTvEpg(ch); }
        });
        return r;
    }

    function updateTvEpg(ch) {
        if (!tvEpg) return;
        if (!ch) { tvEpg.innerHTML = ""; return; }
        var n = TV.epg.now(ch), cur = n && n.cur, next = (n && n.next) || [];
        var h = [];
        h.push("<div class='tvlive__epghead'><span class='badge badge--live'>" + esc(T("LIVE")) + "</span><span class='badge'>" + esc(String(ch.num)) + "</span>" +
            (ch.q && ch.q !== "SD" ? "<span class='badge'>" + esc(ch.q) + "</span>" : "") +
            "<span class='tvlive__epgch'>" + esc(ch.name) + "</span></div>");
        if (cur) {
            h.push("<div class='tvlive__epgcur'><div class='tvlive__epgtime'>" + TV.hhmm(cur[0]) + " – " + TV.hhmm(cur[1]) + " &nbsp; <b>" + esc(cur[2]) + "</b></div>" +
                "<div class='bar tvlive__epgbar'><i style='width:" + Math.round(TV.epg.progress(cur) * 100) + "%'></i></div>" +
                (cur[3] ? "<div class='tvlive__epgdesc'>" + esc(cur[3]) + "</div>" : "") + "</div>");
            next.slice(0, 3).forEach(function (p) {
                h.push("<div class='tvlive__epgnext'><div class='tvlive__epgntime'>" + TV.hhmm(p[0]) + " – " + TV.hhmm(p[1]) + " &nbsp; <b>" + esc(p[2]) + "</b></div>" +
                    (p[3] ? "<div class='tvlive__epgndesc'>" + esc(p[3]) + "</div>" : "") + "</div>");
            });
        } else {
            h.push("<div class='tvlive__epgempty'>" + esc(ch.name) + "</div>");
        }
        h.push("<div class='tvlive__epghint'>" + esc(T("OK: full screen · Hold OK: favorites, multiview")) + "</div>");
        tvEpg.innerHTML = h.join("");
    }

    function buildTvLive() {
        tvLive = el("div", "tvlive");
        tvCatBox = el("div", "tvlive__cats");
        tvChanBox = el("div", "tvlive__chans");
        var tvRight = el("div", "tvlive__right");
        tvVideo = el("div", "tvlive__video");
        tvVideo.appendChild(wait);
        tvVideo.addEventListener("click", function (ev) {
            ev.stopPropagation();
            var ch = playing || (cards && cards.current());
            if (ch) fullScreen(ch);
        });
        tvEpg = el("div", "tvlive__epg");
        tvRight.appendChild(tvVideo);
        tvRight.appendChild(tvEpg);
        tvLive.appendChild(tvCatBox);
        tvLive.appendChild(tvChanBox);
        tvLive.appendChild(tvRight);
        root.appendChild(tvLive);

        // Mobile landscape touch category reordering: press & hold -> drag up/down -> tap anywhere to set position
        function findTvCatRow(node) {
            while (node && node !== tvCatBox && node.nodeType === 1) {
                if (node.classList && node.classList.contains("tvlive__cat")) return node;
                node = node.parentNode;
            }
            return null;
        }
        tvCatBox.addEventListener("touchstart", function (ev) {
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
            var row = findTvCatRow(ev.target);
            if (!row || typeof row._idx !== "number") return;
            var targetIdx = row._idx + 1;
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
                zone = "chips";
                catIndex = catHoldIdx;
                if (catVList) catVList.focus(catIndex - 1, true);
                startCatMove(true);
                catDragActive = true;
                catDragLastY = catHoldY;
                catDragAccum = 0;
                catDragMoved = false;
                catHoldJustStarted = true;
                catHoldConsumedAt = Date.now();
            }, 450);
        }, { passive: true });
        tvCatBox.addEventListener("touchmove", function (ev) {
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
                var stepPx = (catVList && catVList.rowH) ? Math.round(catVList.rowH * 0.72) : 50;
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
        tvCatBox.addEventListener("touchend", endCatTouch, { passive: true });
        tvCatBox.addEventListener("touchcancel", endCatTouch, { passive: true });
        document.addEventListener("click", function (ev) {
            if (!movingCat) return;
            if (Date.now() - catHoldConsumedAt < 250) {
                ev.preventDefault();
                ev.stopPropagation();
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            saveCatMove();
        }, true);
        catVList = new TV.VList({
            clip: tvCatBox, rowH: 70, viewH: 910, render: renderTvCatRow,
            onFocus: function (i) {
                if (movingCat) return;
                var targetIdx = i + 1;
                if (targetIdx >= 1 && targetIdx < cats.length && catIndex !== targetIdx) {
                    catIndex = targetIdx;
                    clearTimeout(chipTimer);
                    chipTimer = setTimeout(function () { loadCategory(); }, 180);
                }
            }
        });
        chanVList = new TV.VList({
            clip: tvChanBox, rowH: 90, viewH: 910, render: renderTvChanRow,
            onFocus: function (i, ch) {
                if (!ch) return;
                if (cards && cards.index !== i) cards.focus(i, true);
                showInfo(ch);
                infoFor = ch;
                schedulePreview(ch, true);
            }
        });
    }

    function buildMobileLive() {
        mLive = el("div", "mlive");
        mStage = el("div", "mlive__stage");
        mVideo = el("div", "mlive__video");
        mWait = el("div", "lv__wait is-hidden", "<div class='osd__spin'></div>");
        mVideo.appendChild(mWait);
        mStageInfo = el("div", "mlive__stagebar");
        mStage.appendChild(mVideo);
        mStage.appendChild(mStageInfo);
        mStage.addEventListener("click", function (ev) {
            ev.stopPropagation();
            var ch = playing || cards.current();
            if (ch) fullScreen(ch);
        });
        mRight = el("div", "mlive__right");
        mCats = el("div", "mlive__cats");
        mSub = el("div", "mlive__sub");
        mSubHead = el("div", "mlive__subhead");
        mList = el("div", "mlive__list");
        mList.addEventListener("scroll", function () {
            if (mRendered < mItems.length && mList.scrollTop + mList.clientHeight >= mList.scrollHeight - 400) {
                appendMobileRows(80);
            }
        });
        mSub.appendChild(mSubHead);
        mSub.appendChild(mList);
        mRight.appendChild(mCats);
        mRight.appendChild(mSub);
        mLive.appendChild(mStage);
        mLive.appendChild(mRight);
        root.appendChild(mLive);
    }

    function setMobileSub(open) {
        mSubOpen = !!open;
        if (mRight) mRight.classList.toggle("has-sub", mSubOpen);
        if (mSubOpen && mCats) {
            var cur = mCats.querySelector(".mlive__cat.is-current");
            if (cur && cur.scrollIntoView) {
                try { cur.scrollIntoView({ block: "nearest", behavior: "smooth" }); } catch (e) { try { cur.scrollIntoView(false); } catch (e2) {} }
            }
        }
    }

    function updateMobileSubHead() {
        if (!mSubHead) return;
        mSubHead.innerHTML = "";
        var c = cats[catIndex];
        var backBtn = el("div", "mlive__subback");
        backBtn.setAttribute("role", "button");
        backBtn.innerHTML = "<span class='mlive__subchev'>‹</span><span class='mlive__subtitle'>" + esc(c ? c.name : T("Live TV")) + "</span>" +
            (c && c.count ? "<span class='mlive__subcnt'>" + esc(String(c.count)) + "</span>" : "");
        backBtn.addEventListener("click", function (ev) {
            ev.stopPropagation();
            setMobileSub(false);
        });
        var curSort = TV.pref("chanOrder") || "default";
        var sortLbl = curSort === "az" ? "A–Z" : curSort === "za" ? "Z–A" : "Sort";
        var sortBtn = el("div", "mlive__sort", "⇅ " + esc(sortLbl));
        sortBtn.setAttribute("role", "button");
        sortBtn.addEventListener("click", function (ev) { ev.stopPropagation(); cycleChanSort(); });
        mSubHead.appendChild(backBtn);
        mSubHead.appendChild(sortBtn);
    }

    function updateMobileStage(ch) {
        if (!mStageInfo) return;
        if (!ch) { mStageInfo.innerHTML = "<div class='mlive__stitle'>" + esc(T("Live TV")) + "</div>"; return; }
        var n = TV.epg.now(ch), cur = n && n.cur;
        var desc = cur && cur[3] ? "<div class='mlive__sdesc'>" + esc(cur[3]) + "</div>" : "";
        var bar = cur ? "<div class='bar mlive__sbar'><i style='width:" + Math.round(TV.epg.progress(cur) * 100) + "%'></i></div>" : "";
        mStageInfo.innerHTML =
            "<div class='mlive__stext'><div class='mlive__stitle'>" + esc(ch.name) + "</div>" +
            (cur ? "<div class='mlive__ssub'>" + esc(cur[2]) + " · " + TV.hhmm(cur[0]) + " – " + TV.hhmm(cur[1]) + "</div>" : "") +
            bar + desc +
            "</div><div class='mlive__fsbtn'>" + esc(T("Full Screen")) + "</div>";
    }

    function setWait(on) {
        if (wait) wait.classList.toggle("is-hidden", !on);
        if (mWait) mWait.classList.toggle("is-hidden", !on);
    }

    function cycleChanSort() {
        var cur = TV.pref("chanOrder") || "default";
        var next = cur === "default" ? "az" : cur === "az" ? "za" : "default";
        TV.setPref("chanOrder", next);
        if (D.regroup) D.regroup();
        var lbl = next === "az" ? "A–Z" : next === "za" ? "Z–A" : "Default";
        TV.toast("Sort: " + lbl);
        renderMobileCats();
        loadCategory(playing && playing.id);
    }

    function renderMobileCats() {
        if (!mCats) return;
        mCats.innerHTML = "";
        var hdr = el("div", "mlive__cathead", esc(T("Categories")));
        hdr.addEventListener("click", function (ev) {
            ev.stopPropagation();
            if (mSubOpen) setMobileSub(false);
        });
        mCats.appendChild(hdr);
        cats.forEach(function (c, i) {
            if (!c || c.id === "pick") return;
            var isCur = i === catIndex;
            var b = el("div", "mlive__cat" + (isCur ? " is-current" : ""));
            var ic = c.id === "fav" ? TV.icon("star", 20) : c.mine ? TV.icon("tv", 20) : "";
            b.innerHTML = (ic ? "<span class='mlive__catic'>" + ic + "</span>" : "") +
                "<span class='mlive__catname'>" + (c.tag ? "<span class='lrow__flag'>" + esc(c.tag) + "</span>" : "") + esc(c.name) + "</span>" +
                (c.count ? "<span class='mlive__catn'>" + esc(String(c.count)) + "</span>" : "") +
                "<span class='mlive__catchev'>›</span>";
            b.addEventListener("click", function (ev) {
                ev.stopPropagation();
                if (mSubOpen && i === catIndex) {
                    setMobileSub(false);
                    return;
                }
                TV.live.selectCat(i);
                setMobileSub(true);
            });
            mCats.appendChild(b);
        });
        updateMobileSubHead();
    }

    function makeMobileRow(ch, idx) {
        var isPlay = playing && playing.id === ch.id;
        var isFav = D.isFav(ch.id);
        var row = el("div", "mlive__row" + (isPlay ? " is-playing" : ""));
        row._chId = ch.id;
        row._ch = ch;
        var logo = el("div", "mlive__logo");
        TV.logoBox(logo, ch);
        var body = el("div", "mlive__body");
        var n = TV.epg.now(ch), cur = n && n.cur;
        var progHtml = "<div class='mlive__prog'>" + (cur ? esc(cur[2]) : "") + "</div>" +
            "<div class='bar'" + (cur ? "" : " style='display:none'") + "><i style='width:" + (cur ? Math.round(TV.epg.progress(cur) * 100) : 0) + "%'></i></div>";
        body.innerHTML = "<div class='mlive__name'><span class='mlive__num'>" + esc(String(ch.num)) + "</span>" + esc(ch.name) +
            (ch.q && ch.q !== "SD" ? "<span class='mlive__q'>" + esc(ch.q) + "</span>" : "") + "</div>" + progHtml;
        var favBtn = el("div", "mlive__fav" + (isFav ? " is-on" : ""), TV.icon(isFav ? "star" : "starLine", 26));
        favBtn.setAttribute("role", "button");
        favBtn.setAttribute("aria-label", isFav ? T("Remove from Favorites") : T("Add to Favorites"));
        favBtn.addEventListener("click", function (ev) {
            ev.stopPropagation();
            var on = D.toggleFav(ch.id);
            favBtn.classList.toggle("is-on", on);
            favBtn.innerHTML = TV.icon(on ? "star" : "starLine", 26);
            favBtn.setAttribute("aria-label", on ? T("Remove from Favorites") : T("Add to Favorites"));
            TV.toast(on ? T("“{name}” added to Favorites", { name: ch.name }) : T("“{name}” removed from Favorites", { name: ch.name }));
        });
        var moreBtn = el("div", "mlive__more", "⋯");
        moreBtn.setAttribute("role", "button");
        moreBtn.setAttribute("aria-label", "Options");
        moreBtn.addEventListener("click", function (ev) {
            ev.stopPropagation();
            cards.focus(idx, true);
            channelMenu(ch);
        });
        row.appendChild(logo);
        row.appendChild(body);
        row.appendChild(favBtn);
        row.appendChild(moreBtn);
        row.addEventListener("click", function (ev) {
            ev.stopPropagation();
            clearTimeout(previewTimer);
            cards.focus(idx, true);
            if (playing && playing.id === ch.id) {
                fullScreen(ch);
            } else {
                playChannel(ch, previewRect());
                updateMobileStage(ch);
            }
        });
        var holdT = null, holdX = 0, holdY = 0;
        row.addEventListener("touchstart", function (ev) {
            if (!ev.touches || ev.touches.length !== 1) return;
            holdX = ev.touches[0].clientX; holdY = ev.touches[0].clientY;
            holdT = setTimeout(function () {
                holdT = null;
                cards.focus(idx, true);
                channelMenu(ch);
            }, 500);
        }, { passive: true });
        row.addEventListener("touchmove", function (ev) {
            if (!holdT || !ev.touches || ev.touches.length !== 1) return;
            if (Math.abs(ev.touches[0].clientX - holdX) > 10 || Math.abs(ev.touches[0].clientY - holdY) > 10) {
                clearTimeout(holdT); holdT = null;
            }
        }, { passive: true });
        row.addEventListener("touchend", function () { if (holdT) { clearTimeout(holdT); holdT = null; } }, { passive: true });
        row.addEventListener("touchcancel", function () { if (holdT) { clearTimeout(holdT); holdT = null; } }, { passive: true });
        return row;
    }

    function appendMobileRows(count) {
        if (!mList) return;
        var frag = document.createDocumentFragment();
        var end = Math.min(mItems.length, mRendered + count);
        for (var i = mRendered; i < end; i++) frag.appendChild(makeMobileRow(mItems[i], i));
        mRendered = end;
        mList.appendChild(frag);
    }

    function renderMobileList(items) {
        if (!mList) return;
        updateMobileSubHead();
        mItems = items || [];
        mRendered = 0;
        mList.innerHTML = "";
        mList.scrollTop = 0;
        var c = cats[catIndex];
        if (!mItems.length) {
            mList.innerHTML = "<div class='mlive__empty'>" + esc(c && c.id === "fav" ? T("No favorites yet: hold OK on a channel to add it.") : T("No channels here.")) + "</div>";
            return;
        }
        appendMobileRows(80);
    }

    function build() {
        root = TV.$("v-live");
        root.innerHTML = "";
        root.appendChild(el("div", "lv__scrim"));
        wait = el("div", "lv__wait is-hidden", "<div class='osd__spin'></div>");
        hero = el("div", "lv__hero");
        root.appendChild(hero);
        var chips = el("div", "lv__chips");
        chipStrip = el("div", "lv__chipstrip");
        chips.appendChild(chipStrip);
        root.appendChild(chips);
        cardsBox = el("div", "lv__cards");
        var inner = el("div", "lv__cardin");
        cardsBox.appendChild(inner);
        root.appendChild(cardsBox);
        nextBox = el("div", "lv__next");
        root.appendChild(nextBox);
        hint = el("div", "lv__hint", esc(T("OK: full screen · Hold OK: favorites, multiview")));
        root.appendChild(hint);
        cards = new TV.HList({ clip: cardsBox, inner: inner, step: 336, viewW: 1728, render: renderCard, onFocus: onCardFocus,
            onWindow: function (a, b) { for (var i = a; i < b; i++) { var c = cards.items[i]; if (c) TV.prefetchLogo(c.logo); } } });
        buildTvLive();
        buildMobileLive();
        built = true;
    }

    /* ---------- categories ---------- */
    function categories() {
        var cat = D.catalog(), adult = TV.pref("showAdult");
        var list = [
            { id: "fav", name: T("Favorites"), count: D.favIds().length },
            { id: "recent", name: T("Recent"), count: (TV.load("recent", []) || []).length },
            { id: "all", name: T("All Channels"), count: 0 }
        ];
        D.chanGroups().forEach(function (g) { list.push({ id: "grp:" + g.id, name: g.name, count: g.ids.length, mine: true }); });   // your own groups
        (cat ? cat.live.cats : []).forEach(function (c) { if ((adult || !c.adult) && !c.off) { list.push(c); list[2].count += c.count; } });
        // first: every category in a list (a big account has hundreds: too many to scroll through here)
        list.unshift({ id: "pick", name: T("Categories"), count: 0 });
        return list;
    }
    /* Every category of your channels in a vertical list, by country or region when there are many.
       Used by Live TV (its first chip), the Guide, and Movies and Series (kindKey "movies" or "series", after their
       genres). top: entries first (Favorites…); onPick(category) */
    function pickCategory(currentId, onPick, top, kindKey, title) {
        var cat = D.catalog(), adult = TV.pref("showAdult"), S = TV.smart, k = kindKey || "live";
        var all = (cat ? cat[k].cats : []).filter(function (c) { return (adult || !c.adult) && !c.off && (k === "live" || !D.catNameHidden(c.name)); });
        function item(c) {
            return { label: (c.tag ? c.tag + " · " : "") + c.name + (c.count ? "  ·  " + c.count : ""), check: c.id === currentId, focus: c.id === currentId,
                     run: function () { onPick(c); } };
        }
        top = top || [];
        if (all.length <= 40) { TV.menu(title || T("Category"), top.concat(all).map(item)); return; }
        var groups = [], by = {}, curGroup = null;
        all.forEach(function (c) {
            var g = c.grp || "";
            if (!by[g]) { by[g] = { id: g, name: D.groupLabel ? D.groupLabel(g) : g && S && S.groupName ? S.groupName(g) : T("Other Categories"), cats: [] }; groups.push(by[g]); }
            by[g].cats.push(c);
            if (c.id === currentId) curGroup = g;
        });
        var other = by[""];
        if (other) { groups.splice(groups.indexOf(other), 1); groups.push(other); }    // the categories of no country last
        TV.menu(title || T("Category"), top.map(item).concat(groups.map(function (g) {
            return { label: g.name + "  ·  " + g.cats.length, check: g.id === curGroup, focus: g.id === curGroup && top.every(function (t) { return t.id !== currentId; }),
                     run: function () { TV.menu(g.name, g.cats.map(item)); } };
        })));
    }
    function buildChips() {
        chipStrip.innerHTML = "";
        chipEls = cats.map(function (c) {
            var icon = c.id === "fav" ? TV.icon("star", 22) + "&nbsp;&nbsp;" : c.id === "pick" ? TV.icon("list", 22) + "&nbsp;&nbsp;" : c.mine ? TV.icon("tv", 22) + "&nbsp;&nbsp;" : "";
            var e = el("div", "chip", icon + (c.tag ? "<span class='lrow__flag'>" + esc(c.tag) + "</span>" : "") + esc(c.name) + (c.count ? "<span class='chip__n'>" + c.count + "</span>" : ""));
            chipStrip.appendChild(e);
            return e;
        });
        renderMobileCats();
        if (catVList) {
            var tvCats = cats.slice(1);
            catVList.set(tvCats, Math.max(0, Math.min(catIndex - 1, tvCats.length - 1)));
            catVList.setActive(zone === "chips" && TV.shell.focusOn() === "view");
        }
    }
    function paintChips() {
        var focusOn = zone === "chips" && TV.shell.focusOn() === "view";
        chipEls.forEach(function (e, i) {
            e.classList.toggle("is-focused", focusOn && i === catIndex);
            e.classList.toggle("is-current", i === catIndex);
        });
        if (catVList) {
            catVList.setActive(focusOn);
            if (catIndex > 0 && catVList.index !== catIndex - 1) catVList.focus(catIndex - 1, true);
        }
        if (chanVList) chanVList.setActive(zone === "cards" && TV.shell.focusOn() === "view");
        var c = chipEls[catIndex];
        if (c) TV.lift(c);
        if (c) {
            var x = c.offsetLeft, w = c.offsetWidth;
            if (x - chipScroll + w > 1650) chipScroll = x + w - 1650;
            if (x - chipScroll < 0) chipScroll = Math.max(0, x - 30);
            chipStrip.style.transform = "translateX(" + (-chipScroll) + "px)";
        }
    }
    function loadCategory(keepId) {
        var c = cats[catIndex];
        if (!c || c.id === "pick") return;
        TV.setPref("liveCat", c.id);
        var items = D.channelsIn(c.id), idx = 0;
        var want = keepId || (playing && playing.id);
        if (want) for (var i = 0; i < items.length; i++) if (items[i].id === want || (items[i].variants && items[i].variants.some(function (v) { return v.id === want; }))) { idx = i; break; }
        cards.set(items, idx);
        cards.setActive(zone === "cards" && TV.shell.focusOn() === "view");
        if (chanVList) {
            chanVList.set(items, idx);
            chanVList.setActive(zone === "cards" && TV.shell.focusOn() === "view");
        }
        var old = cardsBox.querySelector(".lv__empty");
        if (old) old.parentNode.removeChild(old);
        if (!items.length) cardsBox.appendChild(el("div", "lv__empty", esc(c.id === "fav" ? T("No favorites yet: hold OK on a channel to add it.") : T("No channels here."))));
        TV.epg.ensure(items.slice(Math.max(0, idx - 3), idx + 8));
        showInfo(cards.current());
        infoFor = cards.current();          // so the header follows when the guide arrives after (view.refresh)
        renderMobileCats();
        renderMobileList(items);
        updateMobileStage(playing || cards.current());
        schedulePreview(cards.current());
    }

    /* ---------- channel cards ---------- */
    function renderCard(ch) {
        if (!ch) return el("div", "lcard");          // a row asked while the list was changing (a report: live.js:130)
        if (TV.mark) TV.mark("card");
        var c = el("div", "lcard" + (playing && playing.id === ch.id ? " is-playing" : "")), art = el("div", "lcard__art"), logo = el("div", "lcard__logo");
        TV.logoBox(logo, ch);
        art.appendChild(el("span", "lcard__num", String(ch.num)));
        if (ch.q && ch.q !== "SD") art.appendChild(el("span", "lcard__q", esc(ch.q)));
        art.appendChild(logo);
        var n = TV.epg.now(ch), cur = n && n.cur;
        var b = el("div", "lcard__bar"); b.innerHTML = "<i style='width:" + Math.round(TV.epg.progress(cur) * 100) + "%'></i>";
        if (!cur) b.style.display = "none";
        art.appendChild(b);
        if (D.isFav(ch.id)) art.appendChild(el("div", "lcard__fav", TV.icon("star", 22)));
        c.appendChild(art);
        c.appendChild(el("div", "lcard__t", esc(ch.name)));
        var p = el("div", "lcard__p", cur ? esc(cur[2]) : "&nbsp;");
        c.appendChild(p);
        c._pt = cur ? cur[2] : "";
        // New guide data or a minute later: only the programme line and its bar change, the card stays
        c._update = function () {
            var n2 = TV.epg.now(ch), cur2 = n2 && n2.cur, t = cur2 ? cur2[2] : "";
            if (t !== c._pt) { c._pt = t; p.innerHTML = t ? esc(t) : "&nbsp;"; }
            b.style.display = cur2 ? "" : "none";
            if (cur2) b.firstChild.style.width = Math.round(TV.epg.progress(cur2) * 100) + "%";
        };
        return c;
    }
    var infoTimer = null, infoFor = null, refreshJob = null;
    function onCardFocus(i, ch) {
        TV.uncalm(infoTimer);
        if (infoFor !== ch) { hero.classList.add("is-out"); nextBox.classList.add("is-out"); }
        infoTimer = TV.calm(function () {
            showInfo(ch);
            infoFor = ch;
            hero.classList.remove("is-out"); nextBox.classList.remove("is-out");
            TV.epg.ensure(cards.items.slice(Math.max(0, i - 3), i + 8));
        }, 260);
        schedulePreview(ch);
    }

    /* ---------- the programme, at the top left ---------- */
    function showInfo(ch) {
        if (TV.mark) TV.mark("info");
        updateMobileStage(ch);
        updateTvEpg(ch);
        if (!ch) { hero.innerHTML = ""; nextBox.innerHTML = ""; return; }
        var n = TV.epg.now(ch), cur = n && n.cur, now = Date.now();
        var logo = el("div", "lv__logo");
        TV.logoBox(logo, ch);
        hero.innerHTML = "";
        var brand = el("div", "lv__brand");
        brand.appendChild(logo);
        brand.appendChild(el("span", "badge badge--live", esc(T("LIVE"))));
        brand.appendChild(el("span", "badge", String(ch.num)));
        if (D.isFav(ch.id)) brand.appendChild(el("span", "", "<span style='color:#ffd60a;display:flex'>" + TV.icon("star", 28) + "</span>"));
        hero.appendChild(brand);
        hero.appendChild(el("div", "lv__title", esc(cur ? cur[2] : ch.name)));
        if (cur) hero.appendChild(el("div", "lv__meta", "<span>" + TV.hhmm(cur[0]) + " – " + TV.hhmm(cur[1]) + "</span><div class='bar'><i style='width:" + Math.round(TV.epg.progress(cur) * 100) + "%'></i></div><span>" +
            esc(T("{n} min left", { n: Math.max(1, Math.round((cur[1] - now) / 60000)) })) + "</span>"));
        else hero.appendChild(el("div", "lv__meta", "<span>" + esc(ch.name) + "</span>"));
        if (cur && cur[3]) hero.appendChild(el("div", "lv__desc", esc(cur[3])));
        // What comes next on this channel
        nextBox.innerHTML = "";
        TV.epg.range(ch, now, now + 8 * 3600000).filter(function (p) { return p[0] > now; }).slice(0, 4).forEach(function (p) {
            nextBox.appendChild(el("div", "lv__nextitem", "<b>" + TV.hhmm(p[0]) + "</b><span>" + esc(p[2]) + "</span>"));
        });
    }

    function syncMobileRowsInPlace() {
        if (!mList) return;
        var rows = mList.querySelectorAll(".mlive__row");
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i], ch = r._ch;
            if (!ch) continue;
            r.classList.toggle("is-playing", !!(playing && playing.id === ch.id));
            var fb = r.querySelector(".mlive__fav");
            if (fb) {
                var fav = D.isFav(ch.id);
                if (fb.classList.contains("is-on") !== fav) {
                    fb.classList.toggle("is-on", fav);
                    fb.innerHTML = TV.icon(fav ? "star" : "starLine", 26);
                }
            }
            var n = TV.epg.now(ch), cur = n && n.cur;
            var pEl = r.querySelector(".mlive__prog");
            var bEl = r.querySelector(".bar");
            if (pEl) pEl.textContent = cur ? cur[2] : "";
            if (bEl) {
                bEl.style.display = cur ? "" : "none";
                var bi = bEl.querySelector("i");
                if (bi && cur) bi.style.width = Math.round(TV.epg.progress(cur) * 100) + "%";
            }
        }
    }

    /* ---------- the picture behind ---------- */
    function schedulePreview(ch, immediate) {
        clearTimeout(previewTimer);
        if (!ch || !visible || (!immediate && !TV.pref("autoPreview")) || (playing && playing.id === ch.id)) return;
        previewTimer = setTimeout(function () { if (visible) playChannel(ch, previewRect()); }, immediate ? 420 : 800);
    }
    function markPlaying() {
        if (cards) {
            for (var k in cards.cards) { var it = cards.items[k]; cards.cards[k].classList.toggle("is-playing", !!(playing && it && it.id === playing.id)); }
        }
        if (chanVList) {
            for (var ck in chanVList.rows) { var cit = chanVList.items[ck]; chanVList.rows[ck].classList.toggle("is-playing", !!(playing && cit && cit.id === playing.id)); }
        }
        if (mList) {
            var rows = mList.querySelectorAll(".mlive__row");
            for (var i = 0; i < rows.length; i++) rows[i].classList.toggle("is-playing", !!(playing && rows[i]._chId === playing.id));
        }
        updateMobileStage(playing || (cards && cards.current()));
        updateTvEpg(playing || (cards && cards.current()));
    }
    /* url: another address for the channel (timeshift: the helper's copy of it); more: callbacks of the caller too */
    function playChannel(ch, rect, url, more) {
        clearTimeout(previewTimer);
        if (!built) build();
        playing = ch;
        markPlaying();
        setWait(true);
        D.pushRecent(ch.id);
        TV.setPref("lastChannel", ch.id);
        more = more || {};
        var addr = String(url || D.streamUrl(ch)), seen = false;
        /* An Xtream channel in HLS that never started (a provider without HLS): the same channel in MPEG-TS after two
           tries, not the player's five (20 s). When it plays, the account's channels go back to MPEG-TS, unless you
           chose HLS yourself in Settings. */
        function tryTs(later) {
            var src = D.sourceOf(ch);
            if (url || seen || !src || src.type !== "xtream" || !/\.m3u8(\?|$)/i.test(addr) || TV.pref("liveFormatMine")) return false;
            var go = function () {
                if (playing !== ch || seen) return;
                TV.log("channel " + ch.name + ": HLS failed, MPEG-TS tried");
                var back = false;
                playChannel(ch, rect, addr.replace(/\.m3u8(\?|$)/i, ".ts$1"), { onError: more.onError, onTime: function (ms) {
                    if (!back && TV.pref("liveFormat") === "m3u8") { TV.setPref("liveFormat", "ts"); TV.setPref("noAutoHls", 1); TV.toast(T("HLS does not play with this provider: back to MPEG-TS"), true); }
                    back = true;
                    if (more.onTime) more.onTime(ms);
                } });
            };
            // from onReconnect: after the player has closed the stream that failed (js/player.js reconnect)
            if (later) setTimeout(go, 0); else go();
            return true;
        }
        TV.player.play(addr, {
            live: true, rect: rect || FULL, uhd: ch.q === "4K",
            onBuffering: function (b) { if (TV.osd.isOpen()) TV.osd.buffering(b); else setWait(b); },
            onPlaying: function () { setWait(false); if (TV.osd.isOpen()) TV.osd.buffering(false); },
            // the picture moves: no spinner left, in Live TV or full screen
            onTime: function (ms) { seen = true; setWait(false); if (TV.osd.isOpen()) TV.osd.buffering(false); if (more.onTime) more.onTime(ms); },
            onReconnect: function (n) {
                if (n >= 2 && tryTs(true)) return;
                if (TV.osd.isOpen()) TV.osd.buffering(true); else setWait(true);
            },
            onError: function (e) {
                TV.log("channel " + ch.name + " failed: " + e);
                if (more.onError && more.onError(e) === true) return;
                if (tryTs()) return;
                setWait(false);
                // refused right after a video of the same provider was left (#27): it is the provider still counting it
                var msg = /^held /.test(String(e)) ? T("Your provider still counts the video you just left. With an account for one screen, wait a few minutes, then try again.") : T("This channel is not available right now.");
                if (TV.osd.isOpen()) TV.osd.error(msg, String(e));
                else TV.toast(msg, true);
            }
        });
    }

    function fullScreen(ch, ctx) {
        clearTimeout(previewTimer);
        stopRefreshTimer();
        if (!built) build();
        // the same channel opened again after it was stopped (from Home, the Guide…): it starts again
        if (!playing || playing.id !== ch.id || TV.player.state() === "NONE") playChannel(ch, FULL);
        else TV.player.setRect(FULL);
        if (!ctx) ctx = visible && cards.items.length ? cards.items : (D.isFav(ch.id) ? D.favChannels() : D.channelsIn(ch.cat));
        TV.osd.live(ch, ctx, function onClose(last) {
            // Back from full screen: the interface comes back over the same picture
            if (last) { playing = last; select(last.id); markPlaying(); }
            if (!visible) { TV.player.stop(); playing = null; }
            else {
                if (canRefreshLive()) { view.refresh(); armRefreshTimer(); }
                setTimeout(syncMobileVideoRect, 60);
            }
        }, function onZap(c) { playing = c; markPlaying(); });
    }
    function select(id) {
        for (var i = 0; i < cards.items.length; i++) if (cards.items[i].id === id) {
            cards.focus(i, true);
            if (chanVList) chanVList.focus(i, true);
            showInfo(cards.items[i]);
            return;
        }
    }

    /* ---------- menus ---------- */
    /* A channel renamed from its menu ("": the provider's name again): the chips, the cards and the header follow */
    function renamed(ch, v) {
        var id = ch.id, had = !!ch.orig;
        if (!v && !had) return;
        D.renameChannel(ch.variants ? ch.variants.map(function (x) { return x.id; }) : id, v);
        var now = D.channel(id);
        TV.toast(now && now.orig ? T("Now “{name}”", { name: now.name }) : T("The provider's name is back"));
        cats = categories(); buildChips(); paintChips(); loadCategory(id);
        if (TV.pushShelf) TV.pushShelf();                    // APL Launcher's Last Channel and channel row
    }
    function channelMenu(ch) {
        var fav = D.isFav(ch.id), inFav = cats[catIndex] && cats[catIndex].id === "fav";
        var items = [
            { label: fav ? T("Remove from Favorites") : T("Add to Favorites"), icon: fav ? "starLine" : "star", run: function () {
                var on = D.toggleFav(ch.id);
                TV.toast(on ? T("“{name}” added to Favorites", { name: ch.name }) : T("“{name}” removed from Favorites", { name: ch.name }));
                cats = categories(); buildChips(); paintChips();
                if (inFav) loadCategory(); else { cards.refresh(); showInfo(cards.current()); }
            } },
            { label: T("Watch in Multiview"), icon: "grid", run: function () { TV.multiview.open([ch]); } },
            { label: "Sort Channels: " + ((TV.pref("chanOrder") || "default") === "az" ? "A–Z" : (TV.pref("chanOrder") || "default") === "za" ? "Z–A" : "Default"), icon: "list", run: function () { cycleChanSort(); } },
            { label: T("Full Screen"), icon: "tv", run: function () { fullScreen(ch); } }
        ];
        items.splice(1, 0, { label: T("Add to a Group"), icon: "plus", run: function () { groupMenu(ch); } },
                              { label: T("TV Guide for This Channel"), icon: "list", run: function () { guideMenu(ch); } },
                              // your own name for it, everywhere (issue #6); the provider's typed back: no name of yours
                              { label: T("Rename"), icon: "pencil", run: function () {
                                  TV.prompt({ title: T("Rename"), value: ch.name, placeholder: ch.orig || ch.name, onDone: function (v) {
                                      renamed(ch, v === (ch.orig || ch.name) ? "" : v);
                                  } });
                              } });
        if (ch.orig) items.splice(4, 0, { label: T("Provider's Name: {name}", { name: ch.orig }), icon: "restart", run: function () { renamed(ch, ""); } });
        var az = TV.pref("chanOrder") === "az";            // A to Z: no order of yours to change
        if (inFav && fav && !az) {
            items.push({ label: T("Move Up"), icon: "chevron", run: function () { if (D.moveFav(ch.id, -1)) loadCategory(ch.id); } });
            items.push({ label: T("Move Down"), icon: "chevron", run: function () { if (D.moveFav(ch.id, 1)) loadCategory(ch.id); } });
        }
        var curCat = cats[catIndex];
        if (curCat && curCat.mine) {
            var gid = curCat.id.replace(/^grp:/, "");
            items.push({ label: T("Remove from “{group}”", { group: curCat.name }), icon: "trash", run: function () { D.toggleChanGroup(gid, ch.id); afterGroups(); } });
            if (!az) {
                items.push({ label: T("Move Up"), icon: "chevron", run: function () { if (D.moveInChanGroup(gid, ch.id, -1)) loadCategory(ch.id); } });
                items.push({ label: T("Move Down"), icon: "chevron", run: function () { if (D.moveInChanGroup(gid, ch.id, 1)) loadCategory(ch.id); } });
            }
        }
        // hidden: the card goes, the next one takes its place (in Favorites or a group of yours it stays, with Show Again)
        items.push(TV.channelHideItem(ch, function () {
            var list = cards.items, i = list.indexOf(ch), next = list[i + 1] || list[i - 1];
            cats = categories(); buildChips(); paintChips();
            loadCategory(inFav || (curCat && curCat.mine) ? ch.id : next && next.id);
        }));
        if (ch.variants && ch.variants.length > 1) items.push({ label: T("Quality"), icon: "quality", run: function () {
            TV.menu(T("Quality"), ch.variants.map(function (v) {
                return { label: (v.q || T("Standard")) + "  ·  " + (v.raw || v.name), check: playing && playing.id === v.id, run: function () { fullScreen(v); } };
            }));
        } });
        TV.menu(ch.num + "  " + ch.name, items);
    }
    /* The channel's TV guide: automatic, a channel of the provider's guide, or another channel's programmes */
    function guideMenu(ch) {
        var cur = TV.epg.chosen(ch), S = TV.smart;
        function done(msg) { TV.toast(msg); if (cards) { cards.refresh(); showInfo(cards.current()); } }
        var items = [{ label: T("Automatic"), check: !cur, run: function () { TV.epg.setChannelGuide(ch, null); done(T("TV guide: automatic")); } }];
        if (TV.epg.hasGuideList()) items.push({ label: T("Find It in the Guide"), icon: "search", check: !!(cur && cur.id), run: function () {
            TV.prompt({ title: T("Find It in the Guide"), value: ch.name, onDone: function (q) {
                var found = TV.epg.guideSearch(q);
                if (!found.length) { TV.toast(T("Nothing in the guide for “{q}”", { q: q })); return; }
                TV.menu(T("TV Guide for This Channel"), found.map(function (g) {
                    return { label: g.name + (g.name !== g.id ? "  ·  " + g.id : ""), check: !!(cur && cur.id === g.id), run: function () {
                        TV.epg.setChannelGuide(ch, { src: g.src, id: g.id });
                        TV.toast(T("Updating the TV guide…"));
                        TV.epg.loadAll(true).then(function () { done(T("TV guide updated")); });
                    } };
                }));
            } });
        } });
        items.push({ label: T("Same as Another Channel"), icon: "tv", check: !!(cur && cur.ch), run: function () {
            // channels with programmes whose name looks like this one (the HD version of a 4K channel…)
            var me = S.fold(ch.name).replace(/\b(uhd|fhd|hd|sd|4k|hevc|backup|raw)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim(), first = me.split(" ")[0] || me, list = [];
            (D.catalog() ? D.catalog().live.chans : []).forEach(function (c) {
                if (c.id === ch.id || list.length >= 200 || !TV.epg.has(c)) return;
                var f = S.fold(c.name);
                if (first && f.indexOf(first) >= 0) list.push(c);
            });
            list.sort(function (a, b) { return Math.abs(a.name.length - ch.name.length) - Math.abs(b.name.length - ch.name.length); });
            if (!list.length) { TV.toast(T("No channel with a guide has a name like this one.")); return; }
            TV.menu(T("Same as Another Channel"), list.slice(0, 40).map(function (c) {
                var p = TV.epg.now(c);
                return { label: c.name + (p && p.cur ? "  ·  " + p.cur[2] : ""), check: !!(cur && cur.ch === c.id), run: function () { TV.epg.setChannelGuide(ch, { ch: c.id }); done(T("TV guide: the one of {name}", { name: c.name })); } };
            }));
        } });
        TV.menu(T("TV Guide for This Channel"), items);
    }
    /* Your groups: add the channel to one, or to a new one */
    function groupMenu(ch) {
        var items = D.chanGroups().map(function (g) {
            var on = g.ids.indexOf(ch.id) >= 0;
            return { label: g.name, check: on, run: function () {
                var now = D.toggleChanGroup(g.id, ch.id);
                TV.toast(now ? T("“{name}” added to {group}", { name: ch.name, group: g.name }) : T("“{name}” removed from {group}", { name: ch.name, group: g.name }));
                afterGroups(ch.id);
            } };
        });
        items.push({ label: T("New Group"), icon: "plus", run: function () {
            TV.prompt({ title: T("New Group"), placeholder: T("Sport, Kids, News…"), onDone: function (v) {
                var id = D.addChanGroup(v);
                D.toggleChanGroup(id, ch.id);
                TV.toast(T("“{name}” added to {group}", { name: ch.name, group: v }));
                afterGroups(ch.id);
            } });
        } });
        TV.menu(T("Add to a Group"), items);
    }
    function groupChipMenu(c) {
        var gid = c.id.replace(/^grp:/, "");
        TV.menu(c.name, [
            { label: T("Rename"), icon: "keyboard", run: function () { TV.prompt({ title: T("Rename"), value: c.name, onDone: function (v) { D.renameChanGroup(gid, v); afterGroups(); } }); } },
            { label: T("Delete the Group"), icon: "trash", danger: true, run: function () {
                TV.alert({ title: T("Delete “{group}”?", { group: c.name }), message: T("Its channels stay in their categories."), buttons: [
                    { label: T("Cancel") }, { label: T("Delete"), danger: true, run: function () { D.deleteChanGroup(gid); afterGroups(); } }] });
            } }
        ]);
    }
    function afterGroups(keepId) {
        var cur = cats[catIndex] && cats[catIndex].id;
        cats = categories();
        var found = -1;
        for (var i = 0; i < cats.length; i++) if (cats[i].id === cur) { found = i; break; }
        if (found < 0) { catIndex = Math.min(catIndex, cats.length - 1); buildChips(); paintChips(); loadCategory(); return; }
        catIndex = found; buildChips(); paintChips();
        if (String(cur).indexOf("grp:") === 0) loadCategory(keepId); else { cards.refresh(); showInfo(cards.current()); }
    }
    function findNumber(n) {
        var cat = D.catalog();
        if (!cat) return null;
        for (var i = 0; i < cat.live.chans.length; i++) if (cat.live.chans[i].num === n) return cat.live.chans[i];
        return null;
    }

    /* ---------- the screen ---------- */
    var view = {
        show: function () {
            if (!built) build();
            var opening = !visible;           // false: drawn again while open (TV.shell.refreshView), stays where you are
            visible = true;
            document.body.classList.add("in-live");
            cats = categories();
            buildChips();
            var want = TV.pref("liveCat"), last = TV.pref("lastChannel");
            if (want === "fav" && !D.favIds().length) want = null;
            /* Opening Live TV: on Recent, the channel you watched last playing (no question at start-up, js/app.js) */
            var resume = opening && last && D.channel(last) ? last : null;
            if (resume) want = "recent";
            catIndex = D.favIds().length ? 1 : Math.min(4, cats.length - 1);   // after Categories: Favorites, or your first category
            for (var i = 0; i < cats.length; i++) if (cats[i].id === want) { catIndex = i; break; }
            zone = "cards";
            paintChips();
            loadCategory(last);
            this.blur();
            armRefreshTimer();
            var cur = resume && cards.current();
            if (cur && (cur.id === resume || (cur.variants && cur.variants.some(function (v) { return v.id === resume; })))) schedulePreview(cur, true);
        },
        hide: function () {
            visible = false;
            stopRefreshTimer();
            if (movingCat) cancelCatMove();
            clearTimeout(previewTimer);
            document.body.classList.remove("in-live");
            if (!TV.osd.isOpen() && !TV.multiview.isOpen()) { TV.player.stop(); playing = null; }
        },
        enter: function () { zone = cards.items.length ? "cards" : "chips"; cards.setActive(zone === "cards"); paintChips(); armRefreshTimer(); schedulePreview(cards.current(), !(document.body && document.body.classList.contains("is-mobile"))); },
        blur: function () { cards.setActive(false); if (catVList) catVList.setActive(false); if (chanVList) chanVList.setActive(false); paintChips(); },
        key: function (code) {
            var K = TV.KEY, d = TV.digit(code);
            if (d >= 0) { TV.osd.number(d, function (num) { var ch = findNumber(num); if (ch) { select(ch.id); fullScreen(ch); } else TV.toast(T("No channel {n}", { n: num })); }); return true; }
            if (code === K.CH_UP || code === K.CH_DOWN) {
                zone = "cards"; cards.setActive(true); paintChips();
                var delta = code === K.CH_UP ? -1 : 1;
                if (chanVList && !isMobileUi()) { if (!chanVList.move(delta)) TV.sound.edge(); }
                else if (!cards.move(delta)) TV.sound.edge();
                return true;
            }
            if (!isMobileUi() && catVList && chanVList) {
                if (movingCat) {
                    if (code === K.UP) { stepCatMove(-1); return true; }
                    if (code === K.DOWN) { stepCatMove(1); return true; }
                    if (code === K.RIGHT) { saveCatMove(); return true; }
                    if (code === K.LEFT) {
                        var curC = cats[catIndex];
                        cancelCatMove();
                        if (curC) TV.categoryMenu(curC, function () {
                            cats = categories(); catIndex = Math.min(catIndex, cats.length - 1); buildChips(); paintChips(); loadCategory();
                        });
                        return true;
                    }
                    return true;
                }
                if (zone === "chips") {
                    if (code === K.UP) { if (!catVList.move(-1)) return false; return true; }
                    if (code === K.DOWN) { if (!catVList.move(1)) TV.sound.edge(); return true; }
                    if (code === K.RIGHT) {
                        clearTimeout(chipTimer); loadCategory();
                        if (cards.items.length) { zone = "cards"; paintChips(); TV.sound.tick(); schedulePreview(cards.current(), true); }
                        else TV.sound.edge();
                        return true;
                    }
                    if (code === K.LEFT) { TV.sound.edge(); return true; }
                    return true;
                }
                switch (code) {
                    case K.UP: if (!chanVList.move(-1)) return false; return true;
                    case K.DOWN: if (!chanVList.move(1)) TV.sound.edge(); return true;
                    case K.LEFT: zone = "chips"; paintChips(); TV.sound.tick(); return true;
                    case K.RIGHT: TV.sound.edge(); return true;
                    case K.PLAY: case K.PLAYPAUSE: if (cards.current()) fullScreen(cards.current()); return true;
                }
                return false;
            }
            if (zone === "chips") {
                if (code === K.LEFT || code === K.RIGHT) {
                    var n = catIndex + (code === K.LEFT ? -1 : 1);
                    if (n < 0 || n >= cats.length) { TV.sound.edge(); return true; }
                    catIndex = n; TV.sound.tick(); paintChips();
                    clearTimeout(chipTimer);
                    chipTimer = setTimeout(function () { loadCategory(); }, 380);
                    return true;
                }
                if (code === K.DOWN) { if (cards.items.length) { zone = "cards"; cards.setActive(true); paintChips(); TV.sound.tick(); } else TV.sound.edge(); return true; }
                if (code === K.UP) return false;
                return true;
            }
            switch (code) {
                case K.LEFT: if (!cards.move(-1)) TV.sound.edge(); return true;
                case K.RIGHT: if (!cards.move(1)) TV.sound.edge(); return true;
                case K.UP: zone = "chips"; cards.setActive(false); paintChips(); TV.sound.tick(); return true;
                case K.DOWN: TV.sound.edge(); return true;
                case K.PLAY: case K.PLAYPAUSE: if (cards.current()) fullScreen(cards.current()); return true;
            }
            return false;
        },
        ok: function () {
            if (movingCat) { saveCatMove(); return; }
            if (zone === "chips" && cats[catIndex] && cats[catIndex].id === "pick") {
                var cur = TV.pref("liveCat");
                pickCategory(cur, function (c) {
                    for (var i = 0; i < cats.length; i++) if (cats[i].id === c.id) { catIndex = i; break; }
                    loadCategory();
                    zone = cards.items.length ? "cards" : "chips"; cards.setActive(zone === "cards"); paintChips();
                }, cats.filter(function (x) { return x.id === "fav" || x.id === "recent" || x.id === "all" || x.mine; }));
                return;
            }
            if (zone === "chips") { clearTimeout(chipTimer); loadCategory(); if (cards.items.length) { zone = "cards"; cards.setActive(true); paintChips(); } return; }
            var ch = cards.current();
            if (ch) fullScreen(ch);
        },
        canHold: function () { return zone === "cards" ? !!cards.current() : zone === "chips" && !!(cats[catIndex] && (cats[catIndex].kind || cats[catIndex].mine)); },
        longOk: function () {
            if (movingCat) { saveCatMove(); return; }
            if (zone === "chips" && cats[catIndex] && cats[catIndex].mine) { groupChipMenu(cats[catIndex]); return; }
            if (zone === "chips" && cats[catIndex] && cats[catIndex].kind) {
                if (!isMobileUi() && catVList) { startCatMove(); return; }
                TV.categoryMenu(cats[catIndex], function () {
                    cats = categories(); catIndex = Math.min(catIndex, cats.length - 1); buildChips(); paintChips(); loadCategory();
                });
                return;
            }
            var ch = cards.current(); if (ch) channelMenu(ch);
        },
        refresh: function () {
            if (!visible || TV.osd.isOpen() || TV.multiview.isOpen() || !cards) return;
            if (!refreshTimer && canRefreshLive()) armRefreshTimer();
            TV.uncalm(refreshJob);
            refreshJob = TV.calm(function () {
                if (!visible || TV.osd.isOpen() || TV.multiview.isOpen()) return;
                if (TV.mark) TV.mark("refresh");
                for (var k in cards.cards) if (cards.cards[k]._update) cards.cards[k]._update();
                if (chanVList && !isMobileUi()) chanVList.refresh();
                if (isMobileUi()) syncMobileRowsInPlace();
                if (infoFor === cards.current()) showInfo(cards.current());
            }, 500);
        },
        /* Back (#47, as in TiviMate): deep in a list, to its first channel; there, to All Channels; then out as before */
        backHandled: function () {
            if (movingCat) { cancelCatMove(); return true; }
            if (isMobileUi() && mSubOpen) { setMobileSub(false); return true; }
            if (document.body.classList.contains("is-mobile")) return false;      // no focus to step back through
            if (zone === "chips") { zone = "cards"; cards.setActive(true); paintChips(); return true; }
            if (cards.items.length && cards.index > 0) { cards.focus(0); TV.sound.tick(); return true; }
            var all = -1;
            for (var i = 0; i < cats.length; i++) if (cats[i].id === "all") { all = i; break; }
            if (all >= 0 && catIndex !== all) {
                catIndex = all; clearTimeout(chipTimer); paintChips(); loadCategory();
                zone = cards.items.length ? "cards" : "chips"; cards.setActive(zone === "cards"); paintChips(); TV.sound.tick();
                return true;
            }
            return false;
        },
        playChannel: function (ch) { fullScreen(ch); },
        stopTimer: function () { stopRefreshTimer(); }
    };

    D.onChange(function (what) {
        if ((what === "favs" || what === "groups") && built) {
            var curId = cats[catIndex] && cats[catIndex].id;
            cats = categories();
            if (curId) for (var i = 0; i < cats.length; i++) if (cats[i].id === curId) { catIndex = i; break; }
            buildChips();
            paintChips();
            if (visible) {
                if (curId === "fav" || String(curId || "").indexOf("grp:") === 0) loadCategory();
                else if (isMobileUi()) syncMobileRowsInPlace();
            }
        }
    });
    TV.epg.onUpdate(function () { view.refresh(); });
    var refreshTimer = null;
    function canRefreshLive() {
        return visible && !(document && document.hidden) && !(TV.osd && TV.osd.isOpen && TV.osd.isOpen()) && !(TV.multiview && TV.multiview.isOpen && TV.multiview.isOpen());
    }
    function stopRefreshTimer() {
        if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
    }
    function armRefreshTimer() {
        stopRefreshTimer();
        if (!canRefreshLive()) return;
        refreshTimer = setTimeout(function () {
            refreshTimer = null;
            if (!canRefreshLive()) return;
            view.refresh();
            armRefreshTimer();
        }, 60000);
    }
    if (document && document.addEventListener) {
        document.addEventListener("visibilitychange", function () {
            if (document.hidden) stopRefreshTimer();
            else if (canRefreshLive()) { view.refresh(); armRefreshTimer(); }
        });
    }
    TV.views = TV.views || {};
    TV.views.live = view;
    /* ---------- the provider's replay (catch-up): a past programme played from the provider's archive ----------
       Only for the channels the provider marks (Xtream's tv_archive, an M3U's catchup-days or catchup), within their
       days. Xtream: /timeshift/user/pass/{minutes}/{YYYY-MM-DD:HH-MM}/{id}.ts, in the server's own time. An M3U: its
       catchup type (default with catchup-source and its {utc} {start} {duration}… marks, append, shift, xc,
       flussonic), else an Xtream-like address guessed from the channel's (issue #10). */
    function pad2(n) { return (n < 10 ? "0" : "") + n; }
    function localOff(ms) { return -new Date(ms || Date.now()).getTimezoneOffset() * 60000; }
    function stamp(ms, off) { var d = new Date(ms + off); return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate()) + ":" + pad2(d.getUTCHours()) + "-" + pad2(d.getUTCMinutes()); }
    function fill(tpl, start, end) {
        var now = Date.now(), sec = Math.floor(start / 1000), esec = Math.floor(end / 1000), dur = Math.max(60, esec - sec), d = new Date(start), e = new Date(end);
        function fmt(dt, f) {
            return f.replace(/Y/g, dt.getFullYear()).replace(/m/g, pad2(dt.getMonth() + 1)).replace(/d/g, pad2(dt.getDate()))
                    .replace(/H/g, pad2(dt.getHours())).replace(/M/g, pad2(dt.getMinutes())).replace(/S/g, pad2(dt.getSeconds()));
        }
        return String(tpl)
            .replace(/\{(utc|start|utcend|end):([^}]+)\}/g, function (x, k, f) { return fmt(/end/.test(k) ? e : d, f); })
            .replace(/\$\{start\}|\{utc\}|\{start\}/g, sec).replace(/\$\{end\}|\{utcend\}|\{end\}/g, esec)
            .replace(/\$\{now\}|\$\{timestamp\}|\{lutc\}|\{now\}/g, Math.floor(now / 1000))
            .replace(/\{duration:(\d+)\}/g, function (x, k) { return Math.round(dur / (+k || 1)); }).replace(/\$\{duration\}|\{duration\}/g, dur)
            .replace(/\{offset:(\d+)\}/g, function (x, k) { return Math.round((now / 1000 - sec) / (+k || 1)); }).replace(/\$\{offset\}|\{offset\}/g, Math.round(now / 1000 - sec))
            .replace(/\{Y\}/g, d.getFullYear()).replace(/\{m\}/g, pad2(d.getMonth() + 1)).replace(/\{d\}/g, pad2(d.getDate()))
            .replace(/\{H\}/g, pad2(d.getHours())).replace(/\{M\}/g, pad2(d.getMinutes())).replace(/\{S\}/g, pad2(d.getSeconds()));
    }
    /* An Xtream server's replay has two addresses: /timeshift/<user>/<pass>/<min>/<start>/<id>.ts and
       /streaming/timeshift.php?... Some servers answer only one (Reddit: the replay never started; the provider closed
       the first and played the second). The one that played is kept for the playlist (tsFmt), the other is tried at
       once when the first is refused (playCatchup). */
    /* A channel shown as one row for its qualities (HD, FHD, 4K): the replay is often on one of them only (seen: 9665
       with 3 days, its FHD 9666 in the row without any). The version that has it plays the replay. */
    function archOf(ch) {
        if (!ch || ch.arch || !ch.variants) return ch;
        for (var i = 0; i < ch.variants.length; i++) if (ch.variants[i].arch) return ch.variants[i];
        return ch;
    }
    function catchupUrl(ch, start, end, fmt) {
        ch = archOf(ch);
        var src = D.sourceOf(ch), mins = Math.max(1, Math.round((end - start) / 60000));
        if (!src || !ch.arch) return "";
        if (src.type === "xtream" && ch.sid) {
            var off = src.account && typeof src.account.tzOff === "number" ? src.account.tzOff : localOff(start), when = stamp(start, off);
            if ((fmt || src.tsFmt) === "php")
                return src.server + "/streaming/timeshift.php?username=" + encodeURIComponent(src.user) + "&password=" + encodeURIComponent(src.pass) +
                       "&stream=" + ch.sid + "&start=" + when + "&duration=" + mins;
            return src.server + "/timeshift/" + encodeURIComponent(src.user) + "/" + encodeURIComponent(src.pass) + "/" + mins + "/" + when + "/" + ch.sid + ".ts";
        }
        var u = ch.url || "", t = String(ch.cx || "").toLowerCase(), cs = ch.cs || "", sec = Math.floor(start / 1000);
        if (!/^https?:\/\//i.test(u) || t === "none") return "";
        if (t === "shift") return u + (u.indexOf("?") >= 0 ? "&" : "?") + "utc=" + sec + "&lutc=" + Math.floor(Date.now() / 1000);
        if (t === "append") return cs ? u + fill(cs, start, end) : "";
        if (/^(flussonic|fs|flussonic-hls|flussonic-ts)$/.test(t)) {
            var dsec = Math.max(60, Math.floor((end - start) / 1000));
            if (/\/[^\/]+\.m3u8(\?|$)/i.test(u)) return u.replace(/\/([^\/]+)\.m3u8(\?|$)/i, "/$1-" + sec + "-" + dsec + ".m3u8$2");
            return u.replace(/\/(mpegts|[^\/]+\.ts)(\?|$)/i, "/timeshift_abs-" + sec + ".ts$2");
        }
        if (cs) return /^https?:\/\//i.test(cs) ? fill(cs, start, end) : u + fill(cs, start, end);
        // an Xtream panel's M3U (catchup="xc", or nothing said): the address it would have
        var x = /^(https?:\/\/[^\/]+)\/(?:live\/)?([^\/]+)\/([^\/]+)\/(\d+)(?:\.\w+)?(\?.*)?$/i.exec(u);
        return x ? x[1] + "/timeshift/" + x[2] + "/" + x[3] + "/" + mins + "/" + stamp(start, localOff(start)) + "/" + x[4] + ".ts" : "";
    }
    function canCatchup(ch, start) {
        ch = archOf(ch);
        var days = ch && ch.arch ? Math.min(30, ch.arch) : 0, now = Date.now();
        return !!days && start < now - 30000 && start > now - days * 86400000 && !!catchupUrl(ch, start, start + 3600000);
    }
    // p: [start, end, title]; played like a movie (seeking, pause), from its start
    function playCatchup(ch, p, onClose) {
        var url = catchupUrl(ch, p[0], p[1]);
        if (!url) { TV.toast(T("This channel has no replay.")); return; }
        TV.log("replay: " + ch.name + " from " + new Date(p[0]).toISOString());
        var day = new Date(p[0]).toLocaleDateString(TV.locale, { weekday: "long", day: "numeric", month: "long" });
        // an Xtream server's other replay address, tried at once if this one is refused; the one that plays is kept
        var ac = archOf(ch), src = D.sourceOf(ac), alts = [];
        if (src && src.type === "xtream" && ac.sid) {
            var other = src.tsFmt === "php" ? "path" : "php";
            alts.push({ url: catchupUrl(ch, p[0], p[1], other), fmt: other });
        }
        TV.osd.vod({ url: url, item: { id: "replay:" + ch.id, name: p[2] || ch.name, kind: "replay" }, title: p[2] || ch.name, sub: ch.name + " · " + day + " · " + TV.hhmm(p[0]),
                     start: 0, noResume: true, onClose: onClose || function () {}, alts: alts,
                     onAlt: function (a) { TV.log("replay: " + (a.fmt === "php" ? "/streaming/timeshift.php" : "/timeshift/") + " tried, the other address was refused"); },
                     onAltPlays: function (a) { if (src && src.tsFmt !== (a.fmt === "php" ? "php" : undefined)) { D.updateSource(src.id, { tsFmt: a.fmt === "php" ? "php" : "" }); TV.log("replay: this server's address kept"); } } });
    }
    TV.catchup = { url: catchupUrl, can: canCatchup, play: playCatchup, archOf: archOf };

    /* Android: the sound goes on but the picture stays still (Player.java says it after 5 s).
       - The first time on a channel, or just after the box woke up: the channel starts again as it is. Each standby
         of a KickPi box froze the picture once and turned the account to HLS, which its provider does not have.
       - Frozen again within 2 minutes, on an Xtream account's MPEG-TS: HLS for the account's channels (a Fire TV froze
         MPEG-TS channels that were fine in HLS), unless you chose the format yourself in Settings, the account says it
         has no HLS, or HLS already failed with this provider (js/live.js playChannel goes back to MPEG-TS then).
       - Still frozen, or already HLS (a 4K stream a Fire TV Stick cannot keep up with): the channel's next lower
         quality, and 4K no longer comes first on this device. */
    var frozeAt = {};
    TV.player.onVideoStall = function (dropped) {
        var ch = playing;
        TV.log("picture frozen" + (ch ? " on " + ch.name + " " + (ch.q || "") : "") + " (" + dropped + " frames dropped)");
        if (!ch) return;
        var cur = TV.player.current(), rect = (cur && cur.opts && cur.opts.rect) || FULL, now = Date.now();
        var again = frozeAt[ch.id] && now - frozeAt[ch.id] < 120000;
        frozeAt[ch.id] = now;
        if (!again || now - TV.player.backAt() < 60000) { TV.log("picture frozen: " + ch.name + " starts again"); playChannel(ch, rect); return; }
        var src = D.sources().filter(function (s) { return s.id === ch.src; })[0];
        var formats = (src && src.account && src.account.formats) || [];
        if (src && src.type === "xtream" && TV.pref("liveFormat") !== "m3u8" && !TV.pref("liveFormatMine") && !TV.pref("noAutoHls") && (!formats.length || formats.indexOf("m3u8") >= 0)) {
            TV.setPref("liveFormat", "m3u8");
            TV.toast(T("Picture frozen: switching to {quality}", { quality: "HLS" }));
            playChannel(ch, rect);
            return;
        }
        var group = null;
        D.channelsIn(ch.cat).forEach(function (x) { if (x.id === ch.id || (x.variants && x.variants.some(function (v) { return v.id === ch.id; }))) group = x; });
        var S = TV.smart, all = (group && group.variants) || [], r = S.qualityRank(ch.q), next = null;
        all.forEach(function (v) { if (!next && v.id !== ch.id && S.qualityRank(v.q) < r) next = v; });
        if (ch.q === "4K" && TV.noUhd) { TV.noUhd(); D.regroup(); }
        if (!next) return;
        TV.toast(T("Picture frozen: switching to {quality}", { quality: next.q || T("Standard") }));
        playChannel(next, rect);
    };
    TV.live = {
        play: function (ch, ctx) { fullScreen(ch, ctx); },
        findNumber: findNumber,
        playChannel: function (ch, rect, url, more) { playChannel(ch, rect, url, more); },
        pickCategory: pickCategory,
        guideMenu: guideMenu,
        selectCat: function (idx) {
            if (!built || idx < 0 || idx >= cats.length) return;
            clearTimeout(chipTimer);
            catIndex = idx;
            zone = "chips";
            paintChips();
            if (cats[idx] && cats[idx].id === "pick") { view.ok(); return; }
            loadCategory();
            if (cards.items.length) { zone = "cards"; cards.setActive(true); paintChips(); }
        },
        focusCard: function (idx) {
            if (!built || !cards) return;
            zone = "cards";
            cards.setActive(true);
            cards.focus(idx);
            paintChips();
        },
        categories: categories,
        currentCatName: function () { return (cats[catIndex] && cats[catIndex].name) || ""; },
        syncRect: syncMobileVideoRect,
        refreshMobile: syncMobileRowsInPlace
    };
})(window);

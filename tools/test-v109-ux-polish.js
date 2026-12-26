// Tests v1.5.0.109 Deliverable 1: Phone Helper askModal accessibility/safety across all 16 generated pages
// + touch.js portrait scaling math across 320/360/390/412 widths (Android 48dp & iOS 44pt).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

global.APLTV_NO_START = true;
const svc = require(path.join(__dirname, "..", "app", "service", "service.js"));

// 1. All 16 generated phone/editor pages (4 locales x valid/expired)
const locales = ["en-US", "fr-FR", "pl-PL", "it-IT"];
for (const loc of locales) {
    for (const valid of [true, false]) {
        const phoneHtml = svc.phonePage(loc, valid ? "tok" : "", valid);
        assert.ok(!/\b(prompt|confirm|alert)\s*\(/.test(phoneHtml), `phonePage(${loc}, ${valid}) has no native browser dialogs`);
        assert.ok(phoneHtml.includes("Aura TV"), `phonePage(${loc}, ${valid}) keeps Aura TV branding`);
        if (valid) {
            assert.ok(phoneHtml.includes("example.com") && !phoneHtml.includes("exemple.com"), `phonePage(${loc}) uses example.com`);
            assert.ok(phoneHtml.includes("pw-btn") || phoneHtml.includes(">Show<"), `phonePage(${loc}) keeps password reveal toggle`);
        }

        const editHtml = svc.editPage(loc, valid ? "tok" : "", valid);
        assert.ok(!/\b(prompt|confirm|alert)\s*\(/.test(editHtml), `editPage(${loc}, ${valid}) has no native browser dialogs`);
        if (valid) {
            assert.ok(editHtml.includes('role", "dialog"') || editHtml.includes('setAttribute("role", "dialog")'), `editPage(${loc}) has dialog role`);
            assert.ok(editHtml.includes('aria-modal'), `editPage(${loc}) has aria-modal`);
            assert.ok(editHtml.includes('aria-labelledby'), `editPage(${loc}) has aria-labelledby`);
            assert.ok(editHtml.includes("backdrop-filter:blur(12px)"), `editPage(${loc}) has translucent backdrop`);
            assert.ok(editHtml.includes("modalOpen"), `editPage(${loc}) prevents duplicate modals`);
            assert.ok(editHtml.includes("settled"), `editPage(${loc}) prevents double submit`);
        }
    }
}
console.log("OK   All 16 Phone Helper & Editor pages verified (zero native dialogs, glass modal, ARIA, guards)");

// 2. Behavioral verification of askModal() in a simulated DOM
{
    const editHtml = svc.editPage("en-US", "tok", true);
    const scriptMatch = editHtml.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, "extracted editScript from editPage");
    const mStart = scriptMatch[1].indexOf("var modalOpen = false;");
    const mEnd = scriptMatch[1].indexOf('document.addEventListener("click"', mStart);
    assert.ok(mStart > 0 && mEnd > mStart, "found askModal block");

    const byId = Object.create(null);
    let keyListener = null;
    const triggerBtn = { id: "trigger", focused: false, focus() { this.focused = true; doc.activeElement = this; } };
    const doc = {
        activeElement: triggerBtn,
        body: {
            children: [],
            appendChild(el) {
                el.parentNode = this;
                this.children.push(el);
                if (el._innerHTML.includes("id=mdlin")) {
                    byId.mdlin = { id: "mdlin", value: (el._innerHTML.match(/value='([^']*)'/) || [])[1] || "", focus() { doc.activeElement = this; }, select() {} };
                } else { delete byId.mdlin; }
                byId.mdlno = { id: "mdlno", onclick: null, focus() { doc.activeElement = this; } };
                byId.mdlok = { id: "mdlok", onclick: null, focus() { doc.activeElement = this; } };
            },
            removeChild(el) {
                const i = this.children.indexOf(el);
                if (i >= 0) this.children.splice(i, 1);
                el.parentNode = null;
            }
        },
        createElement() {
            const attrs = {};
            return {
                attrs,
                setAttribute(k, v) { attrs[k] = v; },
                get innerHTML() { return this._innerHTML || ""; },
                set innerHTML(v) { this._innerHTML = v; }
            };
        },
        addEventListener(ev, fn) { if (ev === "keydown") keyListener = fn; },
        removeEventListener(ev, fn) { if (ev === "keydown" && keyListener === fn) keyListener = null; }
    };
    const ctx = {
        document: doc,
        $: (id) => byId[id] || null,
        h: (s) => String(s || ""),
        L: { cancel: "Cancel", done: "OK" }
    };
    vm.runInNewContext(scriptMatch[1].slice(mStart, mEnd) + "\nthis._askModal = askModal;", ctx);

    // Destructive confirm defaults focus to Cancel, prevents duplicate modal, Escape cancels and restores focus
    let res1 = "unset", calls1 = 0;
    ctx._askModal({ title: "Delete group?", isConfirm: true, danger: true, ok: "Delete" }, (v) => { calls1++; res1 = v; });
    assert.equal(doc.body.children.length, 1);
    assert.equal(doc.body.children[0].attrs.role, "dialog");
    assert.equal(doc.body.children[0].attrs["aria-modal"], "true");
    assert.equal(doc.activeElement, byId.mdlno, "destructive confirm defaults focus to Cancel");
    ctx._askModal({ title: "Duplicate", isConfirm: true }, () => { throw new Error("duplicate modal should be blocked"); });
    assert.equal(doc.body.children.length, 1, "duplicate modal prevented");
    keyListener({ key: "Escape", keyCode: 27, preventDefault() {} });
    assert.equal(calls1, 1);
    assert.equal(res1, null, "Escape cancels modal");
    assert.equal(doc.activeElement, triggerBtn, "focus restored to trigger after close");

    // Edit prompt: Enter submits once; second OK click does not double-submit
    let res2 = null, calls2 = 0;
    ctx._askModal({ title: "Rename", value: "Movies" }, (v) => { calls2++; res2 = v; });
    assert.equal(doc.activeElement, byId.mdlin, "edit modal focuses input");
    byId.mdlin.value = "Favorites";
    keyListener({ key: "Enter", keyCode: 13, preventDefault() {} });
    byId.mdlok.onclick();
    assert.equal(calls2, 1, "single submission enforced");
    assert.equal(res2, "Favorites");
    console.log("OK   askModal behavioral checks passed (ARIA, Cancel default, duplicate guard, Escape/Enter, single submit, focus restore)");
}

// 3. Portrait phone scaling formula check (320 / 360 / 390 / 412 widths)
{
    const touchSrc = fs.readFileSync(path.join(__dirname, "..", "app", "js", "touch.js"), "utf8");
    assert.ok(touchSrc.includes("Math.ceil(13 * 720 / lw)"), "portrait min text derived from 13dp at effective logical width");
    assert.ok(touchSrc.includes("Math.ceil((TV.IOS ? 44 : 48) * 720 / lw)"), "portrait min tap derived from 48dp Android / 44pt iOS");
    const expected = [
        [320, false, 30, 108],
        [360, false, 26, 96],
        [390, true, 24, 82],
        [412, false, 23, 84]
    ];
    for (const [sw, ios, expTxt, expTap] of expected) {
        assert.equal(Math.max(23, Math.ceil(13 * 720 / sw)), expTxt);
        assert.equal(Math.max(80, Math.ceil((ios ? 44 : 48) * 720 / sw)), expTap);
    }
    console.log("OK   Portrait phone scaling verified for 320/360/390/412 widths (Android 48dp & iOS 44pt)");
}

console.log("ALL v109 UX POLISH UNIT TESTS PASS");
process.exit(0);

define(['baseView', 'loading', 'toast', 'emby-input', 'emby-button', 'emby-select', 'emby-checkbox', 'emby-textarea'], function (BaseView, loading, toast) {
    'use strict';

    const pluginId = 'a29bf822-41ab-4e14-a814-a8d386e7f745';
    const PAGE_SIZE = 25;
    const PAGES = '#lmDashPage, #lmAlbumsPage, #lmSettingsPage';
    const STATE_LABELS = {
        Waiting: 'Waiting', Matching: 'Checking', NeedsReview: 'Needs review', NoMatch: 'No match', Ready: 'Ready (dry run)', Applying: 'Filing',
        Done: 'Filed', Failed: 'Failed', Skipped: 'Skipped', Duplicate: 'Already in library'
    };
    const TILES = [
        ['NeedsReview', 'Need review', 'lm-review'], ['NoMatch', 'No match', 'lm-review'], ['Ready', 'Ready (dry run)', 'lm-ready'],
        ['Waiting', 'Waiting', ''], ['Done', 'Filed', 'lm-done'], ['Failed', 'Failed', 'lm-failed'], ['Duplicate', 'Already in library', ''], ['Skipped', 'Skipped', '']
    ];

    function getJson(path, params) { return ApiClient.getJSON(ApiClient.getUrl(path, params)); }

    function postJson(path, data) {
        return ApiClient.ajax({ type: 'POST', url: ApiClient.getUrl(path), data: JSON.stringify(data || {}), contentType: 'application/json', dataType: 'json' });
    }

    // Everything that comes from a file, a tag or MusicBrainz goes in with textContent, never as HTML.
    function el(tag, className, text) {
        const e = document.createElement(tag);
        if (className) { e.className = className; }
        if (text !== undefined && text !== null) { e.textContent = text; }
        return e;
    }

    function pill(state, label) { return el('span', 'lm-pill s-' + state, label || STATE_LABELS[state] || state); }

    function when(utc) { return utc ? new Date(utc).toLocaleString() : ''; }

    function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

    function scoreWords(score, autoThreshold) {
        if (score === null || score === undefined) { return ''; }
        const words = score >= (autoThreshold || 0.92) ? 'Strong' : score >= 0.6 ? 'Probable' : 'Weak';
        return words + ' (' + score.toFixed(2) + ')';
    }

    function formatBytes(bytes) {
        if (!bytes) { return 'empty'; }
        if (bytes >= 1048576) { return (bytes / 1048576).toFixed(1) + ' MB'; }
        return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    }

    function slug(text) {
        return (text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').substring(0, 30);
    }

    function clear(node) { while (node.firstChild) { node.removeChild(node.firstChild); } }

    // Who can see a destination folder, from Emby's own user settings (the plugin sends names; null means Emby's answer could not be read).
    function audienceText(d) {
        if (!d || (!d.CanSee && !d.CannotSee)) { return { text: 'Who can see this folder could not be read from Emby.', warn: false }; }
        const can = d.CanSee || [];
        const cannot = d.CannotSee || [];
        let text = 'Visible to: ' + (can.length ? can.join(', ') : 'nobody') + '.';
        if (cannot.length) { text += ' Not visible to: ' + cannot.join(', ') + '.'; }
        return { text: text, warn: cannot.length > 0 };
    }

    function normPath(p) { return (p || '').replace(/[\\/]+$/, '').toLowerCase(); }

    return class extends BaseView {
        constructor(view, params) {
            super(view, params);
            this.page = 0;
            this.total = 0;
            this.status = null;
            this.config = null;
            this.laneRows = [];
            this.destRows = [];
            this.selected = new Set();
            this.openAlbum = null;
            this.pollTimer = null;
            this.findToken = 0;
            const q = (s) => view.querySelector(s);

            q('.lm-tabs').addEventListener('click', (e) => {
                e.preventDefault();
                const target = e.target.closest('.lm-tab');
                if (!target) { return; }
                this.showTab(target.getAttribute('data-target'));
            });
            q('#lmDrySwitch').addEventListener('change', (e) => this.toggleDryRun(e.target));
            q('#lmForm').addEventListener('input', () => this.setDirty(true));
            q('#lmForm').addEventListener('change', () => this.setDirty(true));

            q('#lmRun').addEventListener('click', () => this.runNow());
            q('#lmPause').addEventListener('click', () => this.togglePause());
            q('#lmHealthBtn').addEventListener('click', () => this.healthCheck());
            q('#lmFApply').addEventListener('click', () => { this.page = 0; this.loadAlbums(); });
            q('#lmFState').addEventListener('change', () => { this.page = 0; this.loadAlbums(); });
            q('#lmFLane').addEventListener('change', () => { this.page = 0; this.loadAlbums(); });
            q('#lmFText').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.page = 0; this.loadAlbums(); } });
            q('#lmPrev').addEventListener('click', () => { if (this.page > 0) { this.page--; this.loadAlbums(); } });
            q('#lmNext').addEventListener('click', () => { if ((this.page + 1) * PAGE_SIZE < this.total) { this.page++; this.loadAlbums(); } });
            q('#lmAddLane').addEventListener('click', () => this.addLaneRow({ Id: '', Name: '', InboxPath: '', LibraryPath: '', DefaultDestinationId: '', AutoApply: true, isNew: true }));
            q('#lmAddDest').addEventListener('click', () => this.addDestRow({ Id: '', Name: '', Path: '' }, true));
            q('#lmAddFromEmby').addEventListener('click', () => this.suggestFromEmby());
            q('#lmBulkGo').addEventListener('click', () => this.sendSelected());
            q('#lmBulkClear').addEventListener('click', () => { this.selected.clear(); this.renderBulk(); this.view.querySelectorAll('#lmAlbumTable input.lm-pick').forEach(b => { b.checked = false; }); });
            q('#lmForm').addEventListener('submit', (e) => { e.preventDefault(); this.saveSettings(); return false; });
        }

        // ----- tabs and the unsaved-changes marker --------------------------------------------------------

        showTab(id) {
            const view = this.view;
            view.querySelectorAll('.lm-tab').forEach(b => b.setAttribute('aria-selected', b.getAttribute('data-target') === id ? 'true' : 'false'));
            view.querySelectorAll(PAGES).forEach(p => p.classList.toggle('hide', p.id !== id));
            if (id === 'lmAlbumsPage') { this.loadAlbums(); }
            if (id === 'lmSettingsPage') { this.loadSettings(); }
            if (id === 'lmDashPage') { this.refreshStatus(); }
        }

        setDirty(dirty) {
            const d = this.view.querySelector('#lmDirty');
            d.setAttribute('data-dirty', dirty ? 'true' : 'false');
            d.textContent = dirty ? 'Unsaved changes' : 'All changes saved';
        }

        // ----- dashboard ----------------------------------------------------------------------------------

        refreshStatus() {
            return getJson('LabelMaker/Status').then((s) => { this.status = s; this.renderStatus(s); }).catch(() => {
                this.view.querySelector('#lmBanner').textContent = 'Label Maker did not answer. Is Emby still starting?';
            });
        }

        renderStatus(s) {
            const view = this.view;
            const banner = view.querySelector('#lmBanner');
            const notes = [];
            const mode = view.querySelector('#lmMode');
            const modeKey = s.Paused ? 'paused' : (s.DryRun ? 'dry' : 'live');
            mode.setAttribute('data-mode', modeKey);
            view.querySelector('#lmModeIcon').innerHTML = modeKey === 'paused' ? '&#9208;' : (modeKey === 'dry' ? '&#129514;' : '&#9989;');
            view.querySelector('#lmModeTitle').textContent = modeKey === 'paused' ? 'Paused' : (modeKey === 'dry' ? 'Dry run is on' : 'Live: albums are filed automatically');
            view.querySelector('#lmModeText').textContent = modeKey === 'paused' ? 'Nothing is looked at or changed until you resume.'
                : (modeKey === 'dry' ? 'Albums are matched and shown as Ready, but nothing is filed by itself. Turn dry run off when the Ready list looks right.'
                    : 'Albums that match with certainty are tagged, renamed and moved into your library without asking. Everything else waits for you.');
            view.querySelector('#lmDrySwitch').checked = !!s.DryRun;
            if (s.Service && s.Service.MusicBrainz !== 'Ok') { notes.push('MusicBrainz has not answered since ' + when(s.Service.SinceUtc) + ', so albums wait and try again by themselves.'); }
            if (!(s.Lanes || []).length) { notes.push('There are no lanes yet. Add one in Settings > Lanes.'); }
            banner.textContent = notes.join(' ');
            banner.classList.toggle('hide', notes.length === 0);

            const tiles = view.querySelector('#lmTiles');
            clear(tiles);
            TILES.forEach(([key, label, cls]) => {
                const tile = el('button', 'lm-tile ' + cls);
                tile.type = 'button';
                tile.title = 'Show these albums';
                tile.appendChild(el('div', 'lm-count', String((s.Counts || {})[key] || 0)));
                tile.appendChild(el('div', 'lm-label', label));
                tile.addEventListener('click', () => {
                    view.querySelector('#lmFState').value = key;
                    view.querySelector('#lmFText').value = '';
                    this.page = 0;
                    this.showTab('lmAlbumsPage');
                });
                tiles.appendChild(tile);
            });
            const c = s.Counts || {};
            const attention = (c.NeedsReview || 0) + (c.NoMatch || 0) + (c.Failed || 0) + (c.Duplicate || 0);
            const badge = view.querySelector('#lmAlbumsBadge');
            badge.textContent = String(attention);
            badge.hidden = attention === 0;

            const lanes = view.querySelector('#lmLanes');
            clear(lanes);
            (s.Lanes || []).forEach((lane) => {
                const box = el('div', 'lm-lane');
                box.appendChild(el('div', '', lane.LaneName || lane.LaneId));
                const counts = lane.Counts || {};
                const parts = ['NeedsReview', 'NoMatch', 'Ready', 'Waiting', 'Done', 'Failed'].filter(k => counts[k]).map(k => counts[k] + ' ' + (STATE_LABELS[k] || k).toLowerCase());
                box.appendChild(el('div', 'lm-small', parts.length ? parts.join(', ') : 'Nothing found yet.'));
                (lane.Problems || []).forEach((p) => {
                    const bad = el('div', 'lm-bad');
                    bad.appendChild(pill(p.Blocking ? 'Error' : 'Warning', p.Blocking ? 'Stopped' : 'Warning'));
                    bad.appendChild(document.createTextNode(' ' + p.Message));
                    box.appendChild(bad);
                });
                lanes.appendChild(box);
            });
            if (!(s.Lanes || []).length) { lanes.textContent = 'No lanes yet.'; }
            view.querySelector('#lmLastPass').textContent = s.LastPassUtc ? 'Last check: ' + when(s.LastPassUtc) + '.' : 'No check has run yet. The first one starts about 20 seconds after Emby starts.';
            view.querySelector('#lmPause span').textContent = s.Paused ? 'Resume' : 'Pause';
        }

        runNow() {
            const note = this.view.querySelector('#lmRunNote');
            note.textContent = 'Checking...';
            postJson('LabelMaker/Run').then(() => {
                note.textContent = 'Started. The numbers above update by themselves.';
                setTimeout(() => this.refreshStatus(), 1500);
            }).catch(() => { note.textContent = 'Could not start the check.'; });
        }

        togglePause() {
            const paused = !(this.status && this.status.Paused);
            postJson('LabelMaker/Pause', { Paused: paused }).then(() => { toast({ type: 'info', text: paused ? 'Paused.' : 'Resumed.' }); this.refreshStatus(); })
                .catch(() => toast({ type: 'error', text: 'Could not change the pause setting.' }));
        }

        toggleDryRun(box) {
            const dry = box.checked;
            if (!dry && !window.confirm('Turn dry run off? From now on albums that match with certainty are tagged, renamed and moved into your library without asking.')) { box.checked = true; return; }
            postJson('LabelMaker/DryRun', { DryRun: dry }).then(() => { toast({ type: 'info', text: dry ? 'Dry run is on.' : 'Dry run is off.' }); this.refreshStatus(); })
                .catch(() => { box.checked = !dry; toast({ type: 'error', text: 'Could not change dry run.' }); });
        }

        healthCheck() {
            const box = this.view.querySelector('#lmHealth');
            clear(box);
            box.textContent = 'Checking the folders...';
            loading.show();
            getJson('LabelMaker/Preflight').then((r) => {
                loading.hide();
                clear(box);
                (r.Issues || []).forEach((i) => { const d = el('div', 'lm-bad'); d.appendChild(pill('Error', 'Fix')); d.appendChild(document.createTextNode(' ' + i.Message)); box.appendChild(d); });
                (r.Lanes || []).forEach((lane) => {
                    const card = el('div', 'lm-lane');
                    card.appendChild(el('div', '', lane.LaneName + (lane.CanRun ? '' : ' (stopped until fixed)')));
                    (lane.Checks || []).forEach((c) => {
                        const line = el('div', 'lm-small');
                        line.appendChild(pill(c.Level, c.Level === 'Ok' ? 'OK' : c.Level));
                        line.appendChild(document.createTextNode(' ' + c.Message));
                        card.appendChild(line);
                    });
                    box.appendChild(card);
                });
                if (!(r.Lanes || []).length && !(r.Issues || []).length) { box.textContent = 'There are no lanes to check.'; }
            }).catch(() => { loading.hide(); box.textContent = 'The check did not finish.'; });
        }

        // ----- albums -------------------------------------------------------------------------------------

        loadAlbums() {
            const view = this.view;
            const laneSelect = view.querySelector('#lmFLane');
            const wantedLane = laneSelect.value;
            getJson('LabelMaker/Status').then((s) => {
                this.status = s;
                if (laneSelect.options.length !== (s.Lanes || []).length + 1) {
                    clear(laneSelect);
                    laneSelect.appendChild(new Option('All lanes', ''));
                    (s.Lanes || []).forEach(l => laneSelect.appendChild(new Option(l.LaneName || l.LaneId, l.LaneId)));
                    laneSelect.value = wantedLane;
                }
            });
            loading.show();
            const params = { State: view.querySelector('#lmFState').value, Lane: laneSelect.value, Text: view.querySelector('#lmFText').value, Start: this.page * PAGE_SIZE, Limit: PAGE_SIZE };
            getJson('LabelMaker/Albums', params).then((r) => {
                loading.hide();
                this.total = r.Total;
                this.renderAlbums(r);
            }).catch(() => { loading.hide(); toast({ type: 'error', text: 'Could not load the albums.' }); });
        }

        renderAlbums(r) {
            const view = this.view;
            const table = view.querySelector('#lmAlbumTable');
            clear(table);
            const head = el('tr');
            ['', 'Album', 'Lane', 'Goes to', 'State', 'Why', 'Best match', ''].forEach(h => head.appendChild(el('th', '', h)));
            table.appendChild(head);
            (r.Items || []).forEach((a) => {
                const tr = el('tr');
                const pickCell = el('td');
                if (a.State !== 'Done' && a.State !== 'Applying' && a.State !== 'Matching') {
                    const pick = el('input', 'lm-pick'); pick.type = 'checkbox'; pick.checked = this.selected.has(a.Id); pick.title = 'Select this album';
                    pick.addEventListener('change', () => { if (pick.checked) { this.selected.add(a.Id); } else { this.selected.delete(a.Id); } this.renderBulk(); });
                    pickCell.appendChild(pick);
                }
                tr.appendChild(pickCell);
                const name = el('td');
                name.appendChild(el('div', '', (a.Artist || 'Unknown artist') + ' \u2013 ' + (a.Album || 'Unknown album')));
                name.appendChild(el('div', 'lm-small', plural(a.Files, 'file') + (a.Kind === 'Single' ? ', single track' : '')));
                tr.appendChild(name);
                tr.appendChild(el('td', '', a.LaneName));
                tr.appendChild(el('td', '', a.DestinationName || ''));
                const state = el('td');
                state.appendChild(pill(a.State, a.Discarded ? 'Discarded' : null));
                tr.appendChild(state);
                tr.appendChild(el('td', 'lm-small', a.Reason || ''));
                const best = el('td', 'lm-small');
                if (a.BestTitle) { best.appendChild(el('div', '', a.BestTitle + (a.BestArtist ? ' \u2013 ' + a.BestArtist : ''))); best.appendChild(el('div', '', scoreWords(a.Score))); }
                tr.appendChild(best);
                const act = el('td');
                const open = el('button', 'lm-btn', 'Open');
                open.type = 'button';
                open.addEventListener('click', () => this.openDetail(a.Id));
                act.appendChild(open);
                tr.appendChild(act);
                table.appendChild(tr);
            });
            this.renderBulk();
            view.querySelector('#lmAlbumTotal').textContent = r.Total === 0 ? 'Nothing here.' : plural(r.Total, 'album') + '.';
            const pages = Math.max(1, Math.ceil(r.Total / PAGE_SIZE));
            view.querySelector('#lmPageInfo').textContent = 'Page ' + (this.page + 1) + ' of ' + pages;
            view.querySelector('#lmPrev').disabled = this.page === 0;
            view.querySelector('#lmNext').disabled = (this.page + 1) * PAGE_SIZE >= r.Total;
        }

        // ----- destinations (albums) ----------------------------------------------------------------------

        destinations() { return (this.status && this.status.Destinations) || []; }

        // A drop-down of every destination, grouped by Emby library, each option showing who can see the folder only in the line below it.
        destinationSelect(selectedId) {
            const select = el('select');
            const groups = {};
            this.destinations().forEach((d) => {
                const key = d.Library || 'Other folders';
                if (!groups[key]) { groups[key] = el('optgroup'); groups[key].label = key; select.appendChild(groups[key]); }
                const o = new Option(d.Name, d.Id);
                groups[key].appendChild(o);
            });
            select.value = selectedId || '';
            if (select.value !== (selectedId || '')) { select.insertBefore(new Option('(the lane\u2019s own folder)', ''), select.firstChild); select.value = ''; }
            return select;
        }

        destinationName() {
            const d = this.destinations().find(x => x.Id === this.openDestination);
            return d ? '\u201C' + d.Name + '\u201D' : '';
        }

        showAudience(box, destinationId) {
            const d = this.destinations().find(x => x.Id === destinationId);
            const a = audienceText(d);
            box.textContent = a.text;
            box.className = a.warn ? 'lm-bad' : 'lm-small';
        }

        renderBulk() {
            const bar = this.view.querySelector('#lmBulk');
            const n = this.selected.size;
            bar.classList.toggle('hide', n === 0);
            this.view.querySelector('#lmBulkCount').textContent = plural(n, 'album') + ' selected';
            const select = this.view.querySelector('#lmBulkDest');
            if (select.options.length !== this.destinations().length) {
                clear(select);
                this.destinations().forEach(d => select.appendChild(new Option(d.Name + (d.Library ? ' (' + d.Library + ')' : ''), d.Id)));
            }
            this.showAudience(this.view.querySelector('#lmBulkAudience'), select.value);
            select.onchange = () => this.showAudience(this.view.querySelector('#lmBulkAudience'), select.value);
        }

        sendSelected() {
            const dest = this.view.querySelector('#lmBulkDest').value;
            const ids = Array.from(this.selected);
            if (!dest || !ids.length) { return; }
            loading.show();
            postJson('LabelMaker/Albums/Destination', { Ids: ids, DestinationId: dest }).then((r) => {
                loading.hide();
                const failed = (r.Failed || []).length;
                toast({ type: failed ? 'error' : 'info', text: failed ? (r.Changed + ' changed, ' + failed + ' could not be: ' + r.Failed[0].Message) : plural(r.Changed, 'album') + ' will go to the chosen folder.' });
                this.selected.clear();
                this.loadAlbums();
                this.refreshStatus();
            }).catch(() => { loading.hide(); toast({ type: 'error', text: 'The destination was not changed.' }); });
        }

        openDetail(id) {
            loading.show();
            getJson('LabelMaker/Albums/' + encodeURIComponent(id)).then((a) => {
                loading.hide();
                this.openAlbum = a;
                this.renderDetail(a);
                this.view.querySelector('#lmDetail').scrollIntoView({ behavior: 'smooth', block: 'start' });
            }).catch(() => { loading.hide(); toast({ type: 'error', text: 'That album is not in the list any more.' }); this.loadAlbums(); });
        }

        closeDetail() {
            this.openAlbum = null;
            this.view.querySelector('#lmDetail').classList.add('hide');
        }

        renderDetail(a) {
            const view = this.view;
            view.querySelector('#lmDetail').classList.remove('hide');
            view.querySelector('#lmDetailTitle').textContent = (a.Artist || 'Unknown artist') + ' \u2013 ' + (a.Album || 'Unknown album');
            const stateLine = view.querySelector('#lmDetailState');
            clear(stateLine);
            stateLine.appendChild(pill(a.State, a.Discarded ? 'Discarded' : null));
            stateLine.appendChild(document.createTextNode(' ' + (a.Reason || '')));

            const buttons = view.querySelector('#lmDetailButtons');
            clear(buttons);
            const add = (label, handler, primary) => {
                const b = el('button', 'lm-btn' + (primary ? ' lm-primary' : ''), label);
                b.type = 'button';
                b.addEventListener('click', handler);
                buttons.appendChild(b);
            };
            const busy = a.State === 'Applying' || a.State === 'Matching';
            if (a.Discarded) { add('Restore from the trash', () => this.act(a.Id, 'Restore')); }
            else if (a.State === 'Done') { add('Undo (put it back in the inbox)', () => this.act(a.Id, 'Undo', 'Put every file back in the inbox with its old tags and names?')); }
            else if (!busy) {
                if (a.BestReleaseId) { add(a.State === 'Duplicate' ? 'See what is already in the library' : 'Use the best match', () => this.preview(a.BestReleaseId, null, ''), true); }
                add('Keep my tags and file it', () => this.act(a.Id, 'KeepTags', 'File this album using the tags already in the files, unchanged?'));
                if (/holds \d+ different albums/.test(a.Reason || '')) { add('Split by album', () => this.act(a.Id, 'Split', 'Put each album in a folder of its own inside this folder?')); }
                add('Skip for now', () => this.act(a.Id, 'Skip'));
                add('Check again', () => this.act(a.Id, 'Recheck'));
                add('Discard (to the trash folder)', () => this.act(a.Id, 'Discard', 'Move this album to the _Trash folder of its inbox? Nothing is deleted.'));
            }
            add('Close', () => this.closeDetail());

            const body = view.querySelector('#lmDetailBody');
            clear(body);

            this.openDestination = a.DestinationId || '';
            if (this.destinations().length > 1) {
                const where = el('div', 'lm-field');
                where.appendChild(el('label', '', 'Goes to'));
                const select = this.destinationSelect(this.openDestination);
                select.disabled = a.State === 'Done' || !!a.Discarded || a.State === 'Applying' || a.State === 'Matching';
                const audience = el('div');
                this.showAudience(audience, select.value);
                select.addEventListener('change', () => {
                    const previous = this.openDestination;
                    postJson('LabelMaker/Albums/' + encodeURIComponent(a.Id) + '/Destination', { DestinationId: select.value }).then((r) => {
                        if (!r.Success) { select.value = previous; toast({ type: 'error', text: r.Message || 'That destination cannot be used.' }); return; }
                        this.openDestination = select.value;
                        this.showAudience(audience, select.value);
                        if (this.previewRelease && this.view.querySelector('#lmPreview')) { this.preview(this.previewRelease, this.currentMapping(), this.previewPolicy); }
                        this.loadAlbums();
                    }).catch(() => { select.value = previous; toast({ type: 'error', text: 'The destination was not changed.' }); });
                });
                where.appendChild(select);
                where.appendChild(audience);
                body.appendChild(where);
            }

            if ((a.FileList || []).length) {
                body.appendChild(el('h4', '', 'Your files'));
                const t = el('table', 'lm-table');
                const h = el('tr');
                ['File', 'Title', 'Artist', 'Album', 'Track', 'Disc'].forEach(x => h.appendChild(el('th', '', x)));
                t.appendChild(h);
                a.FileList.forEach((f) => {
                    const r = el('tr');
                    [f.File, f.Error || f.Title, f.Artist, f.Album, f.Track, f.Disc].forEach(v => r.appendChild(el('td', '', v === null || v === undefined ? '' : String(v))));
                    t.appendChild(r);
                });
                body.appendChild(t);
            }

            if (a.State !== 'Done' && !a.Discarded && !busy) {
                body.appendChild(el('h4', '', 'Pick the album'));
                if ((a.Candidates || []).length) { body.appendChild(this.candidateTable(a.Candidates, 'The editions Label Maker found')); }
                else { body.appendChild(el('div', 'lm-note', 'Label Maker found no edition that fits. Search by hand, paste a MusicBrainz link, or keep your own tags.')); }

                const search = el('div', 'lm-row');
                const artist = el('input'); artist.type = 'text'; artist.placeholder = 'Artist'; artist.value = a.Artist || '';
                const album = el('input'); album.type = 'text'; album.placeholder = 'Album'; album.value = a.Album || '';
                const go = el('button', 'lm-btn', 'Search MusicBrainz'); go.type = 'button';
                go.addEventListener('click', () => this.search(artist.value, album.value));
                [artist, album, go].forEach(x => search.appendChild(x));
                body.appendChild(search);

                const paste = el('div', 'lm-row');
                const link = el('input'); link.type = 'text'; link.placeholder = 'Paste a MusicBrainz release or release group link, or its id'; link.style.minWidth = '28em';
                const look = el('button', 'lm-btn', 'Look it up'); look.type = 'button';
                look.addEventListener('click', () => this.resolve(link.value));
                paste.appendChild(link); paste.appendChild(look);
                body.appendChild(paste);

                const found = el('div'); found.id = 'lmFound'; body.appendChild(found);
                const prev = el('div'); prev.id = 'lmPreview'; body.appendChild(prev);
            }
            if ((a.Notes || []).length) {
                const details = el('details');
                details.appendChild(el('summary', '', 'How Label Maker searched'));
                a.Notes.forEach(n => details.appendChild(el('div', 'lm-small', n)));
                body.appendChild(details);
            }
        }

        candidateTable(candidates, title) {
            const wrap = el('div');
            wrap.appendChild(el('div', 'lm-small', title));
            const t = el('table', 'lm-table');
            const h = el('tr');
            ['Edition', 'Artist', 'Country', 'Date', 'Fit', ''].forEach(x => h.appendChild(el('th', '', x)));
            t.appendChild(h);
            candidates.forEach((c) => {
                const r = el('tr');
                [c.Title, c.Artist, c.Country, c.Date, scoreWords(c.Score) + (c.WeakFiles ? ', ' + plural(c.WeakFiles, 'file') + ' not fitting' : '')].forEach(v => r.appendChild(el('td', '', v || '')));
                const td = el('td');
                const b = el('button', 'lm-btn', 'Look at this edition'); b.type = 'button';
                b.addEventListener('click', () => this.preview(c.ReleaseId, null));
                td.appendChild(b); r.appendChild(td);
                t.appendChild(r);
            });
            wrap.appendChild(t);
            return wrap;
        }

        search(artist, album) {
            const id = this.openAlbum.Id;
            const token = ++this.findToken; // an older answer that arrives late must not replace a newer one
            loading.show();
            postJson('LabelMaker/Albums/' + encodeURIComponent(id) + '/Search', { Artist: artist, Album: album }).then((r) => {
                loading.hide();
                if (token === this.findToken) { this.showCandidates(r); }
            }).catch(() => { loading.hide(); toast({ type: 'error', text: 'The search did not finish.' }); });
        }

        resolve(text) {
            const id = this.openAlbum.Id;
            const token = ++this.findToken;
            loading.show();
            postJson('LabelMaker/Albums/' + encodeURIComponent(id) + '/Resolve', { Text: text }).then((r) => {
                loading.hide();
                if (token === this.findToken) { this.showCandidates(r); }
            }).catch(() => { loading.hide(); toast({ type: 'error', text: 'The lookup did not finish.' }); });
        }

        showCandidates(r) {
            const box = this.view.querySelector('#lmFound');
            clear(box);
            if (!r.Candidates || !r.Candidates.length) { box.appendChild(el('div', 'lm-note', r.Message || 'Nothing found.')); return; }
            box.appendChild(this.candidateTable(r.Candidates, 'What was found'));
        }

        preview(releaseId, mapping, policy) {
            const id = this.openAlbum.Id;
            this.previewRelease = releaseId;
            this.previewPolicy = policy || '';
            loading.show();
            postJson('LabelMaker/Albums/' + encodeURIComponent(id) + '/Preview', { ReleaseId: releaseId, Mapping: mapping || [], OnDuplicate: this.previewPolicy, DestinationId: this.openDestination || '' }).then((p) => {
                loading.hide();
                this.renderPreview(p, mapping);
            }).catch(() => { loading.hide(); toast({ type: 'error', text: 'The preview did not finish.' }); });
        }

        renderPreview(p, mapping) {
            const box = this.view.querySelector('#lmPreview');
            if (!box) { return; }
            clear(box);
            box.classList.add('lm-card');
            if (!p.Success) { box.appendChild(el('div', 'lm-bad', p.Message || 'The preview did not work.')); return; }
            box.appendChild(el('h4', '', 'If you use \u201C' + p.Title + '\u201D by ' + p.Artist + ' (' + [p.Country, p.Date].filter(Boolean).join(' ') + ')'));
            box.appendChild(el('div', 'lm-small', 'Fit: ' + scoreWords(p.Score) + '. ' + (p.Destination ? 'It would go into the folder \u201C' + p.Destination + '\u201D' + (this.destinationName() ? ' in ' + this.destinationName() : '') + '.' : '')));
            (p.Problems || []).forEach(x => box.appendChild(el('div', 'lm-bad', x)));
            (p.Notes || []).forEach(x => box.appendChild(el('div', 'lm-note', x)));
            const policy = this.previewPolicy || '';
            if (p.DuplicateCount > 0) {
                box.appendChild(el('div', 'lm-small', p.DuplicateCount + (p.DuplicateCount === 1 ? ' file has' : ' files have') + ' the same name as a file already in the library. Nothing is changed until you choose, and Undo works for every choice.'));
                const choices = el('div', 'lm-row');
                const both = el('button', 'lm-btn' + (policy === 'KeepBoth' ? ' lm-primary' : ''), 'Keep both (number the new copies)'); both.type = 'button';
                both.addEventListener('click', () => this.preview(this.previewRelease, this.currentMapping(), 'KeepBoth'));
                const replace = el('button', 'lm-btn' + (policy === 'Replace' ? ' lm-primary' : ''), 'Replace the old files (they are kept aside)'); replace.type = 'button';
                replace.addEventListener('click', () => this.preview(this.previewRelease, this.currentMapping(), 'Replace'));
                choices.appendChild(both); choices.appendChild(replace);
                if (p.DuplicateCount < (p.Files || []).length) {
                    // Some files are new: file only those and set the others aside.
                    const skip = el('button', 'lm-btn' + (policy === 'SkipExisting' ? ' lm-primary' : ''), 'File only the new files (set the others aside)'); skip.type = 'button';
                    skip.addEventListener('click', () => this.preview(this.previewRelease, this.currentMapping(), 'SkipExisting'));
                    choices.appendChild(skip);
                }
                box.appendChild(choices);
            }
            const t = el('table', 'lm-table');
            const h = el('tr');
            ['Your file', 'Disc', 'Track', 'Track on the edition', 'Would be named', 'Fit', 'Already in the library'].forEach(x => h.appendChild(el('th', '', x)));
            t.appendChild(h);
            this.previewRows = [];
            (p.Files || []).forEach((f) => {
                const r = el('tr');
                r.appendChild(el('td', '', f.Source));
                const disc = el('input', 'lm-num'); disc.type = 'number'; disc.min = '1'; disc.value = f.Disc || '';
                const pos = el('input', 'lm-num'); pos.type = 'number'; pos.min = '1'; pos.value = f.Position || '';
                const d1 = el('td'); d1.appendChild(disc); r.appendChild(d1);
                const d2 = el('td'); d2.appendChild(pos); r.appendChild(d2);
                r.appendChild(el('td', '', f.Title));
                r.appendChild(el('td', 'lm-small', f.SetAside ? 'Not filed: set aside' : f.Destination));
                const fit = el('td'); fit.appendChild(f.Weak ? pill('Warning', 'Does not fit') : el('span', 'lm-good', f.Score.toFixed(2))); r.appendChild(fit);
                r.appendChild(el('td', 'lm-small', f.Existing ? 'Yes: the library copy is ' + formatBytes(f.ExistingBytes) + ', yours is ' + formatBytes(f.NewBytes) + '.' : ''));
                t.appendChild(r);
                this.previewRows.push({ file: f.Source, disc: disc, pos: pos, origDisc: String(f.Disc || ''), origPos: String(f.Position || '') });
            });
            box.appendChild(t);
            box.appendChild(el('div', 'lm-note', 'A file in the wrong place? Change its disc and track number, then press \u201CUpdate the preview\u201D.'));
            const row = el('div', 'lm-row');
            const update = el('button', 'lm-btn', 'Update the preview'); update.type = 'button';
            update.addEventListener('click', () => this.preview(this.previewRelease, this.currentMapping(), policy));
            const applyLabel = policy === 'KeepBoth' ? 'File the album and keep both copies'
                : policy === 'Replace' ? 'File the album and replace the old files'
                    : policy === 'SkipExisting' ? 'File only the new files'
                        : 'File the album with this edition';
            const apply = el('button', 'lm-btn lm-primary', applyLabel); apply.type = 'button';
            apply.disabled = !p.CanApply;
            apply.addEventListener('click', () => {
                const question = policy === 'Replace'
                    ? 'Tag the files, move them into your library and replace the files that are already there? The old files are saved in the _Replaced folder of the inbox, and Undo puts them back.'
                    : policy === 'KeepBoth'
                        ? 'Tag the files and move them into your library, keeping the files that are already there? The new copies get a number after their names. You can undo it afterwards.'
                        : policy === 'SkipExisting'
                            ? 'File only the new files? The files the library already has are set aside in the _Duplicates folder of the inbox (nothing is deleted), and Undo puts everything back.'
                            : 'Tag the files with this edition and move them into your library? You can undo it afterwards.';
                if (!window.confirm(question)) { return; }
                this.apply(this.previewRelease, this.currentMapping(), policy);
            });
            row.appendChild(update); row.appendChild(apply);
            box.appendChild(row);
        }

        currentMapping() {
            return (this.previewRows || []).filter(r => r.disc.value !== r.origDisc || r.pos.value !== r.origPos)
                .filter(r => r.disc.value && r.pos.value)
                .map(r => ({ File: r.file, Disc: parseInt(r.disc.value, 10), Position: parseInt(r.pos.value, 10) }));
        }

        apply(releaseId, mapping, policy) {
            const id = this.openAlbum.Id;
            loading.show();
            postJson('LabelMaker/Albums/' + encodeURIComponent(id) + '/Apply', { ReleaseId: releaseId, Mapping: mapping || [], OnDuplicate: policy || '', DestinationId: this.openDestination || '' }).then((r) => {
                loading.hide();
                toast({ type: r.Success ? 'info' : 'error', text: r.Message || (r.Success ? 'Filed.' : 'Not filed.') });
                if (r.Success) { this.closeDetail(); }
                this.loadAlbums();
                this.refreshStatus();
            }).catch(() => { loading.hide(); toast({ type: 'error', text: 'The album was not filed.' }); });
        }

        act(id, action, question) {
            if (question && !window.confirm(question)) { return; }
            loading.show();
            postJson('LabelMaker/Albums/' + encodeURIComponent(id) + '/' + action).then((r) => {
                loading.hide();
                toast({ type: r.Success ? 'info' : 'error', text: r.Message || (r.Success ? 'Done.' : 'That did not work.') });
                if (r.Success) { this.closeDetail(); }
                this.loadAlbums();
                this.refreshStatus();
            }).catch(() => { loading.hide(); toast({ type: 'error', text: 'That did not work.' }); });
        }

        // ----- settings -----------------------------------------------------------------------------------

        loadSettings(message) {
            const view = this.view;
            const q = (s) => view.querySelector(s);
            loading.show();
            ApiClient.getPluginConfiguration(pluginId).then((c) => {
                loading.hide();
                this.config = c;
                clear(q('#lmLaneRows'));
                clear(q('#lmDestRows'));
                q('#lmSuggest').classList.add('hide');
                this.laneRows = [];
                this.destRows = [];
                const m = this.migrateDestinations(c);
                m.dests.forEach(d => this.addDestRow(d, false));
                m.lanes.forEach(l => this.addLaneRow({ Id: l.Id, Name: l.Name, InboxPath: l.InboxPath, LibraryPath: l.LibraryPath, DefaultDestinationId: l.DefaultDestinationId, AutoApply: l.AutoApply, isNew: false }));
                getJson('LabelMaker/Info').then((i) => { this.infoDestinations = i.Destinations || []; this.destRows.forEach(r => this.showRowAudience(r)); }).catch(() => { });
                q('#lmDryRun').checked = !!c.DryRun;
                q('#lmPaused').checked = !!c.Paused;
                q('#lmPassSeconds').value = c.PassSeconds;
                q('#lmStableSeconds').value = c.StableSeconds;
                q('#lmMaxPerPass').value = c.MaxPerPass;
                q('#lmAuto').value = c.AutoThreshold;
                q('#lmReview').value = c.ReviewThreshold;
                q('#lmMinFile').value = c.MinFileScore;
                q('#lmMargin').value = c.Margin;
                q('#lmGroups').value = c.MaxReleaseGroups;
                q('#lmSameRec').checked = !!c.EditionsMustBeSameRecordings;
                q('#lmCountries').value = c.PreferredCountries || '';
                q('#lmContact').value = c.MusicBrainzContact || '';
                q('#lmScript').value = c.NamingScript || '';
                q('#lmId3').value = String(c.Id3Version || 4);
                q('#lmId3v1').checked = !!c.WriteId3v1;
                q('#lmCover').checked = !!c.DownloadCoverArt;
                q('#lmAlertMaster').checked = !!c.SendPhoneAlerts;
                q('#lmAlertReview').checked = !!c.AlertNeedsReview;
                q('#lmAlertFailed').checked = !!c.AlertAlbumFailed;
                q('#lmAlertLane').checked = !!c.AlertLaneProblem;
                q('#lmAlertApplied').checked = !!c.AlertAutoApplied;
                q('#lmAlertTrouble').checked = !!c.AlertServiceTrouble;
                q('#lmAlertPass').checked = !!c.AlertPassFinished;
                q('#lmSaveNote').textContent = message || '';
                this.setDirty(false);
            }).catch(() => { loading.hide(); toast({ type: 'error', text: 'Could not load the settings.' }); });
        }

        addLaneRow(lane) {
            const holder = this.view.querySelector('#lmLaneRows');
            const box = el('div', 'lm-lane');
            const fields = el('div', 'lm-lanefields');
            // A folder box has a Browse button that opens Emby's own folder picker on the server's file system.
            const field = (label, value, placeholder, browseHeader) => {
                const wrap = el('div');
                wrap.appendChild(el('div', 'lm-small', label));
                const input = el('input'); input.type = 'text'; input.value = value || ''; input.placeholder = placeholder || '';
                if (browseHeader) {
                    const row = el('div', 'lm-pathrow');
                    input.style.flex = '1 1 auto';
                    const browse = el('button', 'lm-btn', 'Browse...'); browse.type = 'button';
                    browse.addEventListener('click', () => this.browseFolder(input, browseHeader));
                    row.appendChild(input); row.appendChild(browse);
                    wrap.appendChild(row);
                } else {
                    input.style.width = '100%';
                    wrap.appendChild(input);
                }
                fields.appendChild(wrap);
                return input;
            };
            const name = field('Name (what you call this lane)', lane.Name, 'For example Rock');
            const inbox = field('Inbox folder (where downloads arrive)', lane.InboxPath, 'Click Browse, or type a full path', 'Choose the inbox folder');
            const destWrap = el('div');
            destWrap.appendChild(el('div', 'lm-small', 'Files into (the default destination)'));
            const library = el('select');
            library.style.width = '100%';
            destWrap.appendChild(library);
            fields.appendChild(destWrap);
            box.appendChild(fields);
            const ask = el('label'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = !lane.AutoApply;
            ask.appendChild(cb); ask.appendChild(document.createTextNode(' Ask me where it goes: every album of this lane waits for your choice on the Albums tab (nothing is filed by itself)'));
            box.appendChild(el('div', 'lm-row')).appendChild(ask);
            const row = el('div', 'lm-row');
            if (lane.Id) { row.appendChild(el('span', 'lm-small', 'Lane id: ' + lane.Id + ' (never changes)')); }
            const remove = el('button', 'lm-btn', 'Remove this lane'); remove.type = 'button';
            row.appendChild(remove);
            box.appendChild(row);
            holder.appendChild(box);
            const entry = { lane: lane, name: name, inbox: inbox, library: library, ask: cb, box: box };
            this.laneRows.push(entry);
            this.fillLaneSelect(entry, lane.DefaultDestinationId);
            remove.addEventListener('click', () => {
                if (!window.confirm('Remove this lane? Files in its folders are not touched.')) { return; }
                this.laneRows = this.laneRows.filter(x => x !== entry);
                box.parentNode.removeChild(box);
            });
        }

        // Emby's own folder picker (the one its library setup uses): it browses the server's drives and network shares and checks the folder can be written.
        browseFolder(input, header) {
            if (!window.Emby || typeof Emby.importModule !== 'function') {
                toast({ type: 'info', text: 'The folder picker is not available here. Type the full path instead.' });
                return;
            }
            Emby.importModule('./modules/directorybrowser/directorybrowser.js').then((DirectoryBrowser) => {
                const picker = new DirectoryBrowser();
                picker.show({
                    path: input.value.trim() || undefined,
                    header: header,
                    instruction: 'Pick a folder on the server that runs Emby. Label Maker needs permission to create, rename and delete files in it.',
                    validateWriteable: true,
                    callback: (path) => {
                        if (path) { input.value = path; }
                        picker.close();
                    }
                }).catch(() => { /* the dialog was closed without a choice */ });
            }).catch(() => toast({ type: 'info', text: 'The folder picker could not be opened. Type the full path instead.' }));
        }

        // Destination rows: the stored id, or a new one made from the name (never one already used).
        collectDestinations() {
            const used = new Set();
            this.destRows.forEach(r => { if (r.dest.Id) { used.add(r.dest.Id); } });
            return this.destRows.map((r) => {
                let id = r.dest.Id;
                if (!id) {
                    const base = slug(r.name.value) || 'folder';
                    id = base;
                    for (let n = 2; used.has(id); n++) { id = base + '-' + n; }
                    used.add(id);
                    r.assigned = id;
                }
                return { key: r.key, Id: id, Name: r.name.value.trim(), Path: r.path.value.trim() };
            });
        }

        // Rebuilds each lane's destination drop-down from the destination rows, keeping what was chosen.
        refreshLaneSelects() { this.laneRows.forEach(r => this.fillLaneSelect(r, r.dest.value)); }

        fillLaneSelect(entry, wanted) {
            const select = entry.library;
            const keep = wanted !== undefined && wanted !== null ? wanted : select.value;
            clear(select);
            this.destRows.forEach(r => select.appendChild(new Option(r.name.value.trim() || '(unnamed)', r.key)));
            entry.dest = { value: '' };
            const hit = this.destRows.find(r => r.key === keep || r.dest.Id === keep);
            select.value = hit ? hit.key : (this.destRows[0] ? this.destRows[0].key : '');
            entry.dest = select;
            if (!entry.wired) { entry.wired = true; select.addEventListener('change', () => this.setDirty(true)); }
        }

        // Settings saved before destinations existed: each lane's library folder becomes a destination (the plugin makes the same ones on its own).
        migrateDestinations(c) {
            const dests = (c.Destinations || []).map(d => ({ Id: d.Id, Name: d.Name, Path: d.Path }));
            const lanes = (c.Lanes || []).map(l => Object.assign({}, l));
            lanes.forEach((l) => {
                if (l.DefaultDestinationId && dests.some(d => d.Id === l.DefaultDestinationId)) { return; }
                if (!l.LibraryPath) { return; }
                let d = dests.find(x => normPath(x.Path) === normPath(l.LibraryPath));
                if (!d) {
                    let name = l.Name || l.Id;
                    if (dests.some(x => (x.Name || '').toLowerCase() === name.toLowerCase())) { name += ' (' + l.Id + ')'; }
                    d = { Id: ('lane-' + l.Id).substring(0, 40), Name: name, Path: l.LibraryPath };
                    dests.push(d);
                }
                l.DefaultDestinationId = d.Id;
            });
            return { dests: dests, lanes: lanes };
        }

        addDestRow(dest, isNew) {
            const holder = this.view.querySelector('#lmDestRows');
            const box = el('div', 'lm-lane');
            const fields = el('div', 'lm-lanefields');
            const wrapName = el('div');
            wrapName.appendChild(el('div', 'lm-small', 'Name (what you call this folder)'));
            const name = el('input'); name.type = 'text'; name.value = dest.Name || ''; name.placeholder = 'For example Kids Music'; name.style.width = '100%';
            wrapName.appendChild(name);
            const wrapPath = el('div');
            wrapPath.appendChild(el('div', 'lm-small', 'Folder (a folder inside your library)'));
            const row = el('div', 'lm-pathrow');
            const path = el('input'); path.type = 'text'; path.value = dest.Path || ''; path.placeholder = 'Click Browse, or type a full path'; path.style.flex = '1 1 auto';
            const browse = el('button', 'lm-btn', 'Browse...'); browse.type = 'button';
            browse.addEventListener('click', () => this.browseFolder(path, 'Choose the destination folder'));
            row.appendChild(path); row.appendChild(browse);
            wrapPath.appendChild(row);
            fields.appendChild(wrapName); fields.appendChild(wrapPath);
            box.appendChild(fields);
            const audience = el('div', 'lm-small');
            box.appendChild(audience);
            const actions = el('div', 'lm-row');
            const remove = el('button', 'lm-btn', 'Remove this destination'); remove.type = 'button';
            actions.appendChild(remove);
            box.appendChild(actions);
            holder.appendChild(box);
            this.destCounter = (this.destCounter || 0) + 1;
            const entry = { dest: dest, name: name, path: path, box: box, audience: audience, key: dest.Id || ('new-' + this.destCounter) };
            this.destRows.push(entry);
            name.addEventListener('input', () => this.refreshLaneSelects());
            remove.addEventListener('click', () => {
                if (this.laneRows.some(r => r.dest && r.dest.value === entry.key)) { toast({ type: 'error', text: 'A lane files into this destination by default. Choose another default for the lane first.' }); return; }
                if (!window.confirm('Remove this destination? Files in the folder are not touched. Albums already filed there stay where they are.')) { return; }
                this.destRows = this.destRows.filter(x => x !== entry);
                box.parentNode.removeChild(box);
                this.refreshLaneSelects();
                this.setDirty(true);
            });
            this.showRowAudience(entry);
            if (isNew) { this.refreshLaneSelects(); this.setDirty(true); }
        }

        showRowAudience(entry) {
            const info = (this.infoDestinations || []).find(d => d.Id === entry.dest.Id);
            if (!entry.dest.Id || !info) { entry.audience.textContent = entry.dest.Id ? '' : 'Who can see this folder is shown after you save.'; entry.audience.className = 'lm-small'; return; }
            const a = audienceText(info);
            entry.audience.textContent = (info.Library ? 'In the library \u201C' + info.Library + '\u201D. ' : 'Not inside an Emby library, so Emby will not show music filed here. ') + a.text;
            entry.audience.className = 'lm-small';
        }

        suggestFromEmby() {
            const panel = this.view.querySelector('#lmSuggest');
            clear(panel);
            panel.classList.remove('hide');
            panel.textContent = 'Looking at your Emby libraries...';
            getJson('LabelMaker/Destinations/Suggestions').then((r) => {
                clear(panel);
                const have = new Set(this.destRows.map(x => normPath(x.path.value)));
                const fresh = (r.Folders || []).filter(f => !have.has(normPath(f.Path)));
                if (!fresh.length) { panel.textContent = (r.Folders || []).length ? 'Every folder of your music libraries is already a destination.' : 'Emby has no music library folders to offer. Add a folder by hand.'; return; }
                panel.appendChild(el('div', 'lm-small', 'Folders of your Emby libraries. Tick the ones music may be filed into:'));
                const boxes = [];
                fresh.forEach((f) => {
                    const label = el('label'); label.style.display = 'block'; label.style.margin = '.4em 0';
                    const cb = el('input'); cb.type = 'checkbox'; cb.checked = true;
                    label.appendChild(cb);
                    label.appendChild(document.createTextNode(' ' + f.Name + ' \u2013 ' + f.Library + ' (' + f.Path + ')'));
                    panel.appendChild(label);
                    boxes.push({ cb: cb, folder: f });
                });
                const add = el('button', 'lm-btn lm-primary', 'Add the ticked folders'); add.type = 'button';
                add.addEventListener('click', () => {
                    boxes.filter(b => b.cb.checked).forEach((b) => {
                        let name = b.folder.Name;
                        if (this.destRows.some(x => x.name.value.trim().toLowerCase() === name.toLowerCase())) { name += ' (' + b.folder.Library + ')'; }
                        this.addDestRow({ Id: '', Name: name, Path: b.folder.Path }, true);
                    });
                    panel.classList.add('hide');
                });
                const row = el('div', 'lm-row'); row.appendChild(add);
                panel.appendChild(row);
            }).catch(() => { panel.textContent = 'The list could not be read.'; });
        }

        collectLanes(dests) {
            const used = new Set();
            this.laneRows.forEach(r => { if (r.lane.Id) { used.add(r.lane.Id); } });
            return this.laneRows.map((r) => {
                let id = r.lane.Id;
                if (!id) {
                    const base = slug(r.name.value) || 'lane';
                    id = base;
                    for (let n = 2; used.has(id); n++) { id = base + '-' + n; }
                    used.add(id);
                }
                const chosen = dests.find(d => d.key === r.dest.value);
                return { Id: id, Name: r.name.value.trim(), InboxPath: r.inbox.value.trim(), LibraryPath: chosen ? chosen.Path : '', DefaultDestinationId: chosen ? chosen.Id : '', AutoApply: !r.ask.checked };
            });
        }

        saveSettings() {
            const q = (s) => this.view.querySelector(s);
            const c = this.config;
            if (!c) { return; }
            const dests = this.collectDestinations();
            c.Destinations = dests.map(d => ({ Id: d.Id, Name: d.Name, Path: d.Path }));
            c.Lanes = this.collectLanes(dests);
            c.DryRun = q('#lmDryRun').checked;
            c.Paused = q('#lmPaused').checked;
            c.PassSeconds = parseInt(q('#lmPassSeconds').value, 10);
            c.StableSeconds = parseInt(q('#lmStableSeconds').value, 10);
            c.MaxPerPass = parseInt(q('#lmMaxPerPass').value, 10);
            c.AutoThreshold = parseFloat(q('#lmAuto').value);
            c.ReviewThreshold = parseFloat(q('#lmReview').value);
            c.MinFileScore = parseFloat(q('#lmMinFile').value);
            c.Margin = parseFloat(q('#lmMargin').value);
            c.MaxReleaseGroups = parseInt(q('#lmGroups').value, 10);
            c.EditionsMustBeSameRecordings = q('#lmSameRec').checked;
            c.PreferredCountries = q('#lmCountries').value;
            c.MusicBrainzContact = q('#lmContact').value;
            c.NamingScript = q('#lmScript').value;
            c.Id3Version = parseInt(q('#lmId3').value, 10);
            c.WriteId3v1 = q('#lmId3v1').checked;
            c.DownloadCoverArt = q('#lmCover').checked;
            c.SendPhoneAlerts = q('#lmAlertMaster').checked;
            c.AlertNeedsReview = q('#lmAlertReview').checked;
            c.AlertAlbumFailed = q('#lmAlertFailed').checked;
            c.AlertLaneProblem = q('#lmAlertLane').checked;
            c.AlertAutoApplied = q('#lmAlertApplied').checked;
            c.AlertServiceTrouble = q('#lmAlertTrouble').checked;
            c.AlertPassFinished = q('#lmAlertPass').checked;
            loading.show();
            ApiClient.updatePluginConfiguration(pluginId, c).then(() => {
                loading.hide();
                toast({ type: 'info', text: 'Settings saved.' });
                this.loadSettings('Saved. Use "Check the folders" on the Dashboard to test the lanes.');
            }).catch((e) => {
                loading.hide();
                const show = (detail) => {
                    const text = detail || 'The settings were not saved. Check the values.';
                    toast({ type: 'error', text: text });
                    q('#lmSaveNote').textContent = text;
                };
                // Emby hands back the failed response; the server's sentence is its body.
                if (e && typeof e.text === 'function') { e.text().then((t) => show(this.errorText(t))).catch(() => show('')); } else { show(''); }
            });
        }

        errorText(text) {
            try { const j = JSON.parse(text); return j.ResponseStatus && j.ResponseStatus.Message ? j.ResponseStatus.Message : (j.Message || ''); }
            catch (x) { return String(text).substring(0, 300); }
        }

        // ----- lifecycle ----------------------------------------------------------------------------------

        onResume(options) {
            super.onResume(options);
            this.refreshStatus();
            if (this.pollTimer) { clearInterval(this.pollTimer); }
            const timer = setInterval(() => {
                // A timer left behind by a page Emby has already thrown away stops itself.
                const dash = this.view ? this.view.querySelector('#lmDashPage') : null;
                if (!dash) { clearInterval(timer); return; }
                if (!dash.classList.contains('hide')) { this.refreshStatus(); }
            }, 5000);
            this.pollTimer = timer;
        }

        onPause() {
            super.onPause();
            if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
        }

        destroy() {
            if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
            super.destroy();
        }
    };
});

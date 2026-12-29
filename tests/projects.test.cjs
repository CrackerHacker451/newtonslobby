const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'campus-data.js'), 'utf8');
const mapStart = source.indexOf('function toCampusTeam(');
assert.notEqual(mapStart, -1);
const mapTeam = vm.runInNewContext(source.slice(mapStart) + '\ntoCampusTeam');
const snapshot = data => ({ id: 'p1', data: () => data });
const project = { title: 'Shared', ownerId: 'owner', members: ['owner'] };

test('completed projects remain visible', () => assert.equal(mapTeam(snapshot({ ...project, status: 'Completed' })).status, 'Completed'));
test('status is normalized case-insensitively', () => assert.equal(mapTeam(snapshot({ ...project, status: 'completed' })).status, 'Completed'));
test('in-progress status remains distinct', () => assert.equal(mapTeam(snapshot({ ...project, status: 'In Progress' })).status, 'In Progress'));
test('open projects retain the owner', () => assert.equal(mapTeam(snapshot(project)).ownerId, 'owner'));
test('invalid members are rejected', () => assert.equal(mapTeam(snapshot({ ...project, members: [{}] })), null));
test('object members normalize to IDs', () => assert.equal(mapTeam(snapshot({ ...project, members: [{ uid: 'owner' }] })).memberIds[0], 'owner'));

const methodStart = source.indexOf('    completeTeam(teamId) {');
const methodEnd = source.indexOf('    isSignedIn:', methodStart);
assert.ok(methodStart >= 0 && methodEnd > methodStart);
const method = source.slice(methodStart, methodEnd);

function makeCampus(uid, data) {
    const writes = [];
    const transaction = { get: async () => ({ exists: () => data != null, data: () => data }), update: (ref, patch) => writes.push({ ref, patch }) };
    const context = { auth: { currentUser: uid ? { uid } : null }, db: {}, projects: {}, doc: (_, id) => id, runTransaction: async (_, work) => work(transaction) };
    const campus = vm.runInNewContext('({' + method + '})', context);
    return { campus, writes };
}

test('owner completes a project', async () => {
    const { campus, writes } = makeCampus('owner', project);
    assert.equal(await campus.completeTeam('p1'), 'completed');
    assert.equal(writes.length, 1);
    assert.equal(writes[0].ref, 'p1');
    assert.equal(writes[0].patch.status, 'Completed');
    assert.equal(writes[0].patch.progress, 100);
});

test('non-owner cannot complete', async () => {
    const { campus, writes } = makeCampus('other', project);
    assert.equal(await campus.completeTeam('p1'), 'forbidden');
    assert.equal(writes.length, 0);
});

test('signed-out and missing projects do not write', async () => {
    const guest = makeCampus(null, project);
    const missing = makeCampus('owner', null);
    assert.equal(await guest.campus.completeTeam('p1'), 'unauthenticated');
    assert.equal(await missing.campus.completeTeam('p1'), 'missing');
    assert.equal(guest.writes.length + missing.writes.length, 0);
});

test('repeated completion is a no-op', async () => {
    const { campus, writes } = makeCampus('owner', { ...project, status: 'completed' });
    assert.equal(await campus.completeTeam('p1'), 'completed');
    assert.equal(writes.length, 0);
});

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const renderStart = html.indexOf('function renderTeamsHub(');
const renderEnd = html.indexOf('window.renderTeamsHub', renderStart);
assert.ok(renderStart >= 0 && renderEnd > renderStart);
const renderCode = html.slice(renderStart, renderEnd);

function renderFor(team, user) {
    const grid = { innerHTML: '' };
    const summary = { textContent: '' };
    const context = { document: { getElementById: id => id === 'teams-hub-grid' ? grid : summary }, teamMessage: '', joinedLocalTeamIds: [] };
    Object.assign(context, { getActiveUser: () => user, getFirebaseUser: () => user, allTeams: () => [team], getTeamMemberCount: t => t.memberIds.length, esc: value => String(value || '') });
    vm.runInNewContext(renderCode + '\nrenderTeamsHub', context)([team]);
    return grid.innerHTML;
}

const uiTeam = { ...mapTeam(snapshot(project)), fromFirestore: true };
test('in-progress status is shown on the card', () => assert.match(renderFor({ ...uiTeam, status: 'In Progress' }, { uid: 'owner' }), /Status: In Progress/));
test('owner sees completion control', () => assert.match(renderFor(uiTeam, { uid: 'owner' }), /data-complete-team="p1"/));
test('non-owner does not see completion control', () => assert.doesNotMatch(renderFor(uiTeam, { uid: 'other' }), /data-complete-team/));
test('local preview has no completion control', () => assert.doesNotMatch(renderFor({ ...uiTeam, fromFirestore: false }, { uid: 'owner' }), /data-complete-team/));
test('completed project cannot be joined or completed again', () => {
    const rendered = renderFor({ ...uiTeam, status: 'Completed' }, { uid: 'owner' });
    assert.match(rendered, /data-join-team="p1" disabled/);
    assert.doesNotMatch(rendered, /data-complete-team/);
});

const clickStart = html.indexOf('function handleTeamGridClick(');
const clickEnd = html.indexOf('const sharedTeamId', clickStart);
assert.ok(clickStart >= 0 && clickEnd > clickStart);
const clickCode = html.slice(clickStart, clickEnd);
test('completion button dispatches its project ID', () => {
    let completed;
    const handle = vm.runInNewContext(clickCode + '\nhandleTeamGridClick', { completeTeam: id => { completed = id; } });
    handle({ target: { closest: () => ({ dataset: { completeTeam: 'p1' }, hasAttribute: () => false }) } });
    assert.equal(completed, 'p1');
});


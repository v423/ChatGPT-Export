const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { IDBFactory } = require('fake-indexeddb');

let script = fs.readFileSync('Tampermonkey.js', 'utf8');
const testExport = `
    window.ChatGPTExporter.__test = {
        sanitizeFilename,
        sanitizeImageFilenamePart,
        makeUniqueZipFilename,
        generateUniqueFilename,
        inspectFileAttachment,
        inspectImageAsset,
        extractConversationMessages,
        inspectReferenceFile,
        processContentReferences,
        addFileIfMissing,
        cleanMessageContent,
        detectScriptLocale,
        getScriptTranslation,
        upsertConversationEntry,
        getConversationCacheKey,
        loadConversationListCache,
        hydrateConversationListCache,
        openConversationListDb,
        persistConversationListCache,
        fetchRootConversationPages,
        clearConversationListCacheMemory,
        captureConversationListResponse,
        listConversations,
        isConversationListCacheComplete,
        isConversationListCacheFresh,
        mapWithConcurrency,
        inspectConversationCompleteness,
        buildNormalizedConversation,
    };
`;
script = script.replace(/\n\}\)\(\);\s*$/, `${testExport}\n})();`);

const window = {};
const documentElement = {
  setAttribute() {},
};
const document = {
  documentElement,
  body: {
    appendChild() {},
    removeChild() {},
  },
  createElement() {
    return {
      style: {},
      set textContent(value) {
        this._textContent = value;
      },
      get textContent() {
        return this._textContent || '';
      },
      click() {},
    };
  },
  getElementById() {
    return null;
  },
  cookie: '',
};

Object.assign(window, {
  fetch: async () => ({ json: async () => ({}) }),
  addEventListener() {},
  dispatchEvent() {},
  ChatGPTExporter: {},
});

const sandbox = {
  window,
  document,
  XMLHttpRequest: function XMLHttpRequest() {},
  Headers,
  CustomEvent: function CustomEvent(type) { this.type = type; },
  URL,
  Request,
  location: new URL('https://chatgpt.com/'),
  indexedDB: new IDBFactory(),
  async fetch(url) {
    assert.match(url, /^\/api\/auth\/session/);
    return { ok: true, json: async () => ({ accessToken: 'secret-token', user: { id: 'test-user' } }) };
  },
  console,
  setTimeout() {},
  alert() {},
};
sandbox.XMLHttpRequest.prototype.open = function open() {};

vm.runInNewContext(script, sandbox, { filename: 'Tampermonkey.js' });

const helpers = window.ChatGPTExporter.__test;
assert.ok(helpers, 'test helpers should be exposed in test mode');

assert.equal(helpers.detectScriptLocale(['zh-CN']), 'zh-CN');
assert.equal(helpers.detectScriptLocale(['zh-TW']), 'zh-TW');
assert.equal(helpers.detectScriptLocale(['zh-HK']), 'zh-TW');
assert.equal(helpers.detectScriptLocale(['zh-Hant']), 'zh-TW');
assert.equal(helpers.detectScriptLocale(['en-GB']), 'en-US');
assert.equal(helpers.detectScriptLocale(['fr-FR']), 'en-US');
assert.equal(helpers.getScriptTranslation('button.export', {}, 'zh-CN'), '导出对话');
assert.equal(helpers.getScriptTranslation('button.export', {}, 'zh-TW'), '匯出對話');
assert.equal(helpers.getScriptTranslation('button.export', {}, 'en-US'), 'Export Conversations');
assert.equal(
  helpers.getScriptTranslation('status.listSummary', { total: 3, filtered: 2, visible: 1, selected: 1 }, 'en-US'),
  '3 total, 2 filtered, showing 1, selected 1'
);

assert.equal(
  helpers.sanitizeFilename(' ../bad/name:*? "with" <chars>. ', 'fallback'),
  'bad-name--- -with- -chars'
);

assert.equal(
  helpers.sanitizeFilename('', 'fallback'),
  'fallback'
);

const longName = 'x'.repeat(200);
assert.equal(helpers.sanitizeFilename(longName).length, 120);

assert.equal(
  helpers.sanitizeImageFilenamePart('sediment://file_abc/../../evil name?.png'),
  'sediment-file_abc-evil-name-png'
);

const registry = new Map();
assert.equal(helpers.makeUniqueZipFilename('chat.json', registry, 'project/'), 'chat.json');
assert.equal(helpers.makeUniqueZipFilename('chat.json', registry, 'project/'), 'chat (2).json');
assert.equal(helpers.makeUniqueZipFilename('chat.json', registry, 'other/'), 'chat.json');

const generated = helpers.generateUniqueFilename({
  title: 'bad/name:*?',
  conversation_id: '00000000-0000-0000-0000-123456789abc',
});
assert.equal(generated, 'bad-name_123456789abc.json');

const attachment = helpers.inspectFileAttachment({
  file_id: 'file_abc123',
  name: '../paper?.pdf',
  content_type: 'application/pdf',
});
assert.equal(attachment.filename, 'paper-.pdf');
assert.equal(attachment.file_id, 'file_abc123');

const namedUpload = helpers.inspectFileAttachment({
  name: 'Memoria_PFG_Javier_Sarobe.docx',
  content_type: 'file_attachment',
});
assert.equal(namedUpload.filename, 'Memoria_PFG_Javier_Sarobe.docx');
assert.equal(namedUpload.key, 'Memoria_PFG_Javier_Sarobe.docx');

const mergedUploads = [];
helpers.addFileIfMissing(mergedUploads, namedUpload, 'text_part');
helpers.addFileIfMissing(mergedUploads, {
  file_id: 'file_real123',
  filename: 'Memoria_PFG_Javier_Sarobe.docx',
  content_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}, 'attachment');
assert.equal(mergedUploads.length, 1);
assert.equal(mergedUploads[0].file_id, 'file_real123');
assert.ok(mergedUploads[0].aliases.includes('Memoria_PFG_Javier_Sarobe.docx'));
assert.ok(mergedUploads[0].aliases.includes('file_real123'));

const referenceFile = helpers.inspectReferenceFile({
  type: 'sandbox_path',
  matched_text: 'paper.pdf',
  sandbox_path: '/mnt/data/paper.pdf',
});
assert.equal(referenceFile.filename, 'paper.pdf');
assert.equal(referenceFile.key, '/mnt/data/paper.pdf');

const processed = helpers.processContentReferences('See paper.pdf', [{
  type: 'sandbox_path',
  matched_text: 'paper.pdf',
  sandbox_path: '/mnt/data/paper.pdf',
}]);
assert.equal(processed.text, 'See ([paper.pdf][1])');
assert.equal(processed.footnotes[0].url, 'chatgpt-file:%2Fmnt%2Fdata%2Fpaper.pdf');

assert.equal(
  helpers.cleanMessageContent('A \uE200cite\uE202turn686317calculator0\uE201 B'),
  'A  B'
);
assert.equal(
  helpers.cleanMessageContent('A citeturn686317calculator0 B'),
  'A  B'
);

const duplicateImageConversation = {
  mapping: {
    root: { parent: null, children: ['user-msg'] },
    'user-msg': {
      parent: 'root',
      children: [],
      message: {
        id: 'msg_1',
        author: { role: 'user' },
        content: {
          content_type: 'multimodal_text',
          parts: [
            'please read this image',
            {
              content_type: 'image_asset_pointer',
              asset_pointer: 'sediment://file_image123',
            },
          ],
        },
        metadata: {
          attachments: [{
            content_type: 'image/png',
            asset_pointer: 'sediment://file_image123',
            url: 'https://example.test/image.png',
          }],
        },
      },
    },
  },
};

const duplicateImageMessages = helpers.extractConversationMessages(duplicateImageConversation);
assert.equal(duplicateImageMessages.length, 1);
assert.equal(duplicateImageMessages[0].images.length, 1);
assert.equal(duplicateImageMessages[0].images[0].asset_pointer, 'sediment://file_image123');
assert.equal(duplicateImageMessages[0].images[0].url, 'https://example.test/image.png');
assert.equal(duplicateImageMessages[0].images[0].source, 'multimodal_text,attachment');


// Versioned archive normalization retains every source mapping node and branch.
const archiveFixture = {
  conversation_id: 'archive-123',
  title: 'Archive fixture',
  create_time: 1700000000,
  current_node: 'assistant-main',
  custom_source_field: { preserved: true },
  mapping: {
    root: { parent: null, children: ['user-main', 'user-alternative'], message: null },
    'user-main': { parent: 'root', children: ['assistant-main'], message: { id: 'user-1', author: { role: 'user' }, content: { parts: ['hello'] } } },
    'assistant-main': { parent: 'user-main', children: [], message: { id: 'assistant-1', author: { role: 'assistant' }, metadata: { channel: 'analysis', content_references: [{ type: 'grouped_webpages', items: [{ url: 'https://example.test/source' }] }], attachments: [{ file_id: 'file-1' }] }, content: { content_type: 'text', parts: ['answer'] } } },
    'user-alternative': { parent: 'root', children: [], message: { id: 'user-2', author: { role: 'user' }, content: { parts: ['alternate branch'] } } }
  }
};
const archiveFixtureBefore = JSON.stringify(archiveFixture);
const archiveIntegrity = helpers.inspectConversationCompleteness(archiveFixture);
assert.equal(archiveIntegrity.status, 'complete');
assert.equal(archiveIntegrity.mapping_node_count, 4);
assert.deepEqual(Array.from(archiveIntegrity.current_path), ['assistant-main', 'user-main', 'root']);
const normalizedArchive = helpers.buildNormalizedConversation(archiveFixture, archiveIntegrity);
assert.equal(normalizedArchive.format, 'chat-archive/v1');
assert.equal(normalizedArchive.schema_version, 1);
assert.equal(normalizedArchive.nodes.length, 4);
assert.equal(normalizedArchive.messages.length, 3);
const normalizedAssistant = normalizedArchive.messages.find(message => message.node_id === 'assistant-main');
assert.equal(normalizedAssistant.message_id, 'assistant-1');
assert.equal(normalizedAssistant.role, 'assistant');
assert.equal(normalizedAssistant.channel, 'analysis');
assert.equal(normalizedAssistant.parent_node_id, 'user-main');
assert.equal(normalizedAssistant.is_current_path, true);
assert.equal(normalizedAssistant.citations.length, 1);
assert.equal(normalizedAssistant.attachments.length, 1);
assert.equal(normalizedArchive.nodes.find(node => node.node_id === 'user-alternative').is_current_path, false);
assert.equal(normalizedArchive.nodes.find(node => node.node_id === 'assistant-main').is_current_path, true);
assert.deepEqual(normalizedArchive.source_metadata.custom_source_field, { preserved: true });
assert.equal(JSON.stringify(archiveFixture), archiveFixtureBefore, 'normalization must not mutate the original source object');
const incompleteArchive = {
  current_node: 'missing-current',
  mapping: { root: { parent: null, children: ['missing-child'] } }
};
const incompleteIntegrity = helpers.inspectConversationCompleteness(incompleteArchive);
assert.equal(incompleteIntegrity.status, 'incomplete');
assert.equal(incompleteIntegrity.current_node_missing, true);
assert.equal(incompleteIntegrity.missing_child_ids[0].missing_child_id, 'missing-child');

console.log('filename helpers ok');

// Captured app responses contribute list metadata and do not mark a partial page complete.
helpers.clearConversationListCacheMemory();
const listUrl = new URL('https://chatgpt.com/backend-api/conversations?offset=0&limit=100&order=updated');
helpers.captureConversationListResponse(listUrl, null, {
  items: [{ id: 'chat-2', title: 'Captured title', create_time: 1700000200, update_time: 1700000300 }]
});
const captured = helpers.loadConversationListCache(null);
assert.equal(captured.entries.get('chat-2').title, 'Captured title');
assert.equal(captured.rootComplete, false);

// Archive state from an authoritative root-list page can change in either direction.
const archiveMap = new Map();
helpers.upsertConversationEntry(archiveMap, { id: 'chat-3', title: 'Archive state' }, { is_archived: true });
helpers.upsertConversationEntry(archiveMap, { id: 'chat-3', title: 'Archive state' }, { is_archived: false });
assert.equal(archiveMap.get('chat-3').is_archived, false);

// The project sidebar preview is cached with its project label.
const sidebarUrl = new URL('https://chatgpt.com/backend-api/gizmos/snorlax/sidebar');
helpers.captureConversationListResponse(sidebarUrl, 'ws-123', {
  items: [{
    gizmo: { gizmo: { id: 'project-1', display: { name: 'Project One' } } },
    conversations: { items: [{ id: 'project-chat-1', title: 'Project chat' }] }
  }]
});
const workspaceCache = helpers.loadConversationListCache('ws-123');
assert.equal(workspaceCache.entries.get('project-chat-1').projectTitle, 'Project One');

async function verifyPersistentCache() {
  const cache = await helpers.hydrateConversationListCache(null);
  const personalKey = helpers.getConversationCacheKey(null);
  assert.equal(personalKey, 'test-user:personal');
  assert.notEqual(helpers.getConversationCacheKey('ws-123'), personalKey);
  helpers.upsertConversationEntry(cache.entries, {
    id: 'chat-1', title: 'Local title', update_time: 1700000100,
    extra: 'message body'
  });
  cache.rootComplete = true;
  cache.projectComplete = true;
  cache.rootUpdatedAt = Date.now();
  cache.projectUpdatedAt = Date.now();
  await helpers.persistConversationListCache(null, cache);
  const db = await helpers.openConversationListDb();
  const persisted = await new Promise(resolve => {
    const request = db.transaction('lists').objectStore('lists').get(personalKey);
    request.onsuccess = () => resolve(request.result);
  });
  assert.ok(persisted, 'conversation metadata should be cached in IndexedDB');
  assert.doesNotMatch(JSON.stringify(persisted), /accessToken|secret-token|message body/i);
  helpers.clearConversationListCacheMemory();
  const restored = await helpers.hydrateConversationListCache(null);
  assert.equal(restored.entries.get('chat-1').title, 'Local title');
  assert.equal(helpers.isConversationListCacheFresh(restored, null), true);
  assert.equal((await helpers.hydrateConversationListCache('ws-abc')).entries.size, 0);

  const offsets = [];
  sandbox.fetch = async url => {
    const params = new URL(url, 'https://chatgpt.com').searchParams;
    if (params.has('is_archived')) return { ok: true, json: async () => ({ items: [] }) };
    const offset = Number(params.get('offset'));
    offsets.push(offset);
    assert.ok(offset < 2, 'refresh must stop at the first page overlapping the cache');
    const item = offset === 0 ? { id: 'new', title: 'New', update_time: 1700000200 } :
      { id: 'chat-1', title: 'Local title', update_time: 1700000100 };
    return { ok: true, json: async () => ({ items: [item], has_more: true }) };
  };
  const refreshed = new Map();
  await helpers.fetchRootConversationPages(refreshed, {}, restored.entries);
  assert.deepEqual(offsets, [0, 1]);
  assert.equal(refreshed.get('new').title, 'New');

  const fetch = sandbox.fetch;
  const updates = [];
  offsets.length = 0;
  document.cookie = 'oai-did=test-device';
  restored.rootUpdatedAt = Date.now() - 5 * 60 * 1000;
  sandbox.fetch = async url => {
    assert.equal(updates[0]?.source, 'local', 'show IndexedDB-backed results before requesting a list page');
    return fetch(url);
  };
  const result = await helpers.listConversations(null, (entries, meta) => {
    updates.push({ source: meta.source, ids: Array.from(entries, entry => entry.id) });
  });
  assert.deepEqual(updates[0], { source: 'local', ids: ['chat-1'] });
  assert.deepEqual(Array.from(result, entry => entry.id), ['new', 'chat-1']);
  assert.deepEqual(offsets, [0, 1]);
}

verifyPersistentCache().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

// Project list fan-out is bounded instead of firing every project's requests at once.
(async () => {
  let activeWorkers = 0;
  let maxWorkers = 0;
  await helpers.mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async () => {
    activeWorkers++;
    maxWorkers = Math.max(maxWorkers, activeWorkers);
    await Promise.resolve();
    activeWorkers--;
  });
  assert.ok(maxWorkers <= 2, 'project list concurrency should respect its configured limit');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

// Root conversations refresh frequently; project lists refresh on a separate 30-minute window.
const now = Date.now();
const workspaceFreshness = {
  rootComplete: true,
  projectComplete: true,
  rootUpdatedAt: now - 10 * 60 * 1000,
  projectUpdatedAt: now - 10 * 60 * 1000,
};
assert.equal(helpers.isConversationListCacheFresh(workspaceFreshness, 'ws-123', true), true);
assert.equal(helpers.isConversationListCacheFresh(workspaceFreshness, 'ws-123'), false);
workspaceFreshness.rootUpdatedAt = now;
assert.equal(helpers.isConversationListCacheFresh(workspaceFreshness, 'ws-123'), true);
workspaceFreshness.projectUpdatedAt = now - 31 * 60 * 1000;
assert.equal(helpers.isConversationListCacheFresh(workspaceFreshness, 'ws-123'), false);

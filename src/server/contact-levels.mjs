const fail = (status, message, publicCode) => { throw Object.assign(new Error(message), { status, publicCode }); };

export function contactLevelId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    fail(400, 'Проверьте идентификатор уровня.');
  }
  return value.toLowerCase();
}

export function readContactLevels(tx) {
  return tx.prepare('SELECT version,levels FROM contact_level_settings WHERE singleton').get();
}

export async function saveContactLevels(tx, actor, input) {
  if (!Number.isSafeInteger(input?.version) || input.version < 1 || !Array.isArray(input.levels)
    || input.levels.length > 99 || Object.keys(input).some(key => !['version', 'levels'].includes(key))) {
    fail(400, 'Проверьте версию и список уровней. Можно добавить до 99 уровней.');
  }
  const levels = input.levels.map(row => {
    if (!row || Object.keys(row).some(key => !['id', 'name'].includes(key)) || typeof row.name !== 'string' || !row.name.trim() || row.name.trim().length > 80) {
      fail(400, 'Укажите название каждого уровня длиной до 80 символов.');
    }
    return { id: contactLevelId(row.id), name: row.name.trim() };
  });
  const ids = new Set(levels.map(row => row.id));
  if (ids.size !== levels.length || new Set(levels.map(row => row.name.toLocaleLowerCase('ru'))).size !== levels.length) {
    fail(400, 'Названия и идентификаторы уровней должны быть уникальными.');
  }
  const current = await tx.prepare('SELECT version,levels FROM contact_level_settings WHERE singleton FOR UPDATE').get();
  if (current.version !== input.version) {
    fail(409, 'Список уровней изменился. Загрузите актуальную версию и проверьте правки.', 'contact_levels_version_conflict');
  }
  const deleted = current.levels.filter(row => !ids.has(row.id));
  if (deleted.length) {
    const used = await tx.prepare(`SELECT 1 FROM work_objects o CROSS JOIN LATERAL jsonb_array_elements(o.customer_contacts) contact
      WHERE contact->>'level_id'=ANY(?::text[]) LIMIT 1`).get(deleted.map(row => row.id));
    if (used) fail(409, 'Удаляемый уровень используется в карточке объекта. Сначала перенесите контакты на другой уровень или выберите «Без уровня».', 'contact_level_in_use');
  }
  const saved = await tx.prepare('UPDATE contact_level_settings SET version=version+1,levels=?::jsonb WHERE singleton RETURNING version,levels').get(JSON.stringify(levels));
  await tx.prepare("INSERT INTO audit_log(user_id,event,created_at) VALUES(?,'update_contact_levels',?)").run(actor.id, new Date().toISOString());
  return saved;
}

export function contactAssignment(row, previous, levels) {
  if (row.level_id === null) return {};
  if (row.level_id !== undefined) {
    const id = contactLevelId(row.level_id);
    if (!levels.some(level => level.id === id)) fail(409, 'Выбранный уровень больше недоступен. Обновите список уровней.', 'contact_level_unavailable');
    return { level_id: id };
  }
  // Old forms can echo a rank from before a reorder. A rank never assigns a catalog ID.
  const ranked = row.level != null && row.level !== '' || row.level_name != null && row.level_name !== '';
  if (ranked && !previous) fail(400, 'Выберите уровень контакта из общего списка.');
  if (ranked && (previous.level_id || row.level !== previous.level || (row.level_name ?? '') !== (previous.level_name ?? ''))) {
    fail(409, 'Откройте актуальную карточку и выберите уровень контакта из общего списка.', 'contact_level_unavailable');
  }
  if (previous?.level_id) return { level_id: previous.level_id };
  // Retain an unresolved legacy pair verbatim until the editor explicitly assigns or clears it.
  return Object.fromEntries(['level', 'level_name'].filter(key => previous && Object.hasOwn(previous, key)).map(key => [key, previous[key]]));
}

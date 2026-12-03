import { getContactLevels } from '../settings/contact-level-settings.js';

export function levelsForObjectEditor(section, record, can, api) {
  if (record.id && section === 'contacts' && can('view_object_contacts')) {
    return getContactLevels(api).then((catalog) => catalog.levels);
  }
  return [];
}

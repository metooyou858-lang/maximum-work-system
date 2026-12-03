export const resources = {
  workday: { title: 'Рабочий день' },
  objects: { title: 'Объекты', singular: 'объект', action: 'Добавить объект', fields: [] },
  employees: {
    title: 'Сотрудники',
    singular: 'сотрудника',
    action: 'Добавить сотрудника',
    columns: [
      ['full_name', 'ФИО'],
      ['birth_date', 'Дата рождения'],
      ['clothing_size', 'Одежда'],
      ['shoe_size', 'Обувь'],
    ],
    fields: [
      ['full_name', 'ФИО', 'text'],
      ['position', 'Должность', 'text'],
      ['email', 'Личный email', 'email'],
      ['phone', 'Телефон', 'tel'],
      ['photo', 'Фотография', 'file'],
      ['birth_date', 'Дата рождения', 'date'],
      [
        'clothing_size',
        'Размер одежды',
        'select',
        ['40', '42', '44', '46', '48', '50', '52', '54', '56', '58', '60', '62'],
      ],
      [
        'shoe_size',
        'Размер обуви',
        'select',
        ['35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46', '47'],
      ],
    ],
  },
  equipment: {
    title: 'Оборудование',
    action: 'Добавить оборудование',
    fields: [
      ['name', 'Название'],
      ['inventory_number', 'Инвентарный номер'],
      ['equipment_type', 'Тип оборудования'],
      ['serial_number', 'Серийный номер'],
    ],
  },
  warehouse: { title: 'Склад' },
  settings: { title: 'Системные настройки' },
};

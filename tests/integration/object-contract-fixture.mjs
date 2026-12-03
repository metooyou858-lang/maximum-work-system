import assert from 'node:assert/strict';

export async function attachConcludedContract(request, objectPath, token) {
  const current = await request(objectPath, undefined, token);
  assert.equal(current.status, 200);
  const uploaded = await request(`${objectPath}/contract-file`, { version: current.data.version, name: 'Учебный договор.pdf', mime: 'application/pdf', data_base64: Buffer.from('%PDF-1.4\nSynthetic test contract\n%%EOF').toString('base64') }, token);
  assert.equal(uploaded.status, 200, 'Файл договора сохранён через реальный API');
  const concluded = await request(objectPath, { version: uploaded.data.version, contract_concluded: true }, token, 'PUT');
  assert.equal(concluded.status, 200, 'Заключение договора подтверждено через реальный API');
  return concluded.data;
}

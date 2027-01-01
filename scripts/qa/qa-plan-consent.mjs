/** Exercise the real editor, risk preview and scheduler without firing a plan. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openPluginCatalog } from './fixtures/tool-panel.mjs';

const output = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(output, { recursive: true });
const fixture = await mkdtemp(path.join(output, 'plan-consent-'));
const workspace = path.join(fixture, 'workspace');
let app;
try {
  await mkdir(workspace);
  const desktop = await launchTestDesktop(workspace, path.join(fixture, 'profile'), 1280, 850);
  app = desktop.app;
  const { page } = desktop;
  await app.evaluate(({ dialog }, folder) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: [folder] };
    };
  }, workspace);
  await page.evaluate(() => window.piApi.chooseWorkspace());
  for (const projectCwd of [null, workspace]) {
    const name = projectCwd ? '项目授权' : '托管目录授权';
    const id = await page.evaluate(async ({ projectCwd, name }) => {
      const input = {
        projectCwd, name, prompt: '输出本周报告', permissionPolicy: { mode: 'workspace' },
        schedule: { kind: 'once', date: '2099-01-01', time: '12:00', zone: 'UTC' },
      };
      const preview = await window.piApi.planRiskPreview({ ...input, workdir: projectCwd || '' });
      return window.piApi.planSave({ ...input, acknowledgeRisk: true, riskAckFingerprint: preview.fingerprint });
    }, { name, projectCwd });
    const read = () => page.evaluate(async id => (await window.piApi.planList()).find(p => p.id === id), id);
    assert.equal((await read()).status, 'active');
    await page.reload();
    await openPluginCatalog(page);
    await page.locator('.spatial-subnav').getByRole('button', { name: '全部计划', exact: true }).click();
    await page.locator('.plan-ticket-head-hit').filter({ hasText: name }).click();
    for (const checked of [false, true]) {
      await page.locator('.plan-detail-drawer').getByRole('button', { name: '编辑', exact: true }).click();
      const editor = page.locator('.plan-editor');
      const ack = editor.locator('.plan-risk-ack input');
      await ack.waitFor();
      assert.equal(await ack.isChecked(), !checked);
      await ack.setChecked(checked);
      await editor.getByRole('button', { name: '保存更改' }).click();
      await editor.waitFor({ state: 'detached' });
      const saved = await read();
      assert.equal(saved.status, checked ? 'active' : 'needs_confirmation');
      assert.equal(Boolean(saved.nextAt), checked);
      assert.equal(Boolean(saved.riskAckFingerprint), checked);
    }
    console.log(name, '撤回和重新确认通过');
  }
} finally {
  try { await app?.close(); } finally { await rm(fixture, { recursive: true, force: true }); }
}

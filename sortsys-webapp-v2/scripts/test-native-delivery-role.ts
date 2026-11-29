import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createClient, type Client } from "@sortsys/v2-client";
import { DELIVERY_NOTES_ROLE } from "@sortsys/zerotrust/sortsys";
import {
  activatePreparedContent,
  approvePreparedContent,
  inspectPreparedContent,
} from "../app/lib/backups/contentRestore";
import {
  approveMemberInvitation,
  createMemberInvitation,
  signInMemberInvitation,
} from "../app/lib/crypto/invitations";
import {
  changeAreaActionAccesses,
  changeMemberAccess,
  changeProjectCreation,
} from "../app/lib/crypto/permissions";
import {
  acceptVaultWithKey,
  unlockedAccount,
} from "../app/lib/crypto/session";
import { createBusinessClient } from "../app/lib/data/businessClient";
import { deliveryCollection } from "../app/lib/data/deliveryNoteData";
import { deliveryProjectLabelCollection } from "../app/lib/data/deliveryProjectLabel";
import { provisionOwnedCollections } from "../app/lib/data/prepareCollections";
import { newProductRowId, publicId } from "../app/lib/data/products";
import { projectCollection, projectPayload } from "../app/lib/data/projectData";
import { projectAccessArea } from "../app/lib/data/projectScope";
import { protectedCollection, required } from "../app/lib/data/protectedObjects";
import { createBusinessRow } from "../app/lib/data/rowCodec";
import { acquireDataRuntime } from "../app/lib/data/runtime/session";
import { duckDriver } from "../app/lib/data/testing/duckDriver.mjs";
import { projectNumberFromId } from "../app/lib/invoiceNumbering";

const noCatalogue = {
  catalogue: "none",
  customers: "none",
  contacts: "none",
  vendors: "none",
  prices: "none",
  assistant: false,
} as const;
const fresh = { strategy: "network-only" } as const;
const memberUsername = "delivery.member";
const memberPassword = "Disposable-delivery-role-account-2026!";

type BrowserLogin = { username: string; password: string };
type BrowserOwner = BrowserLogin & { tenant: string };

async function exerciseBrowser(fixture: {
  owner: BrowserLogin;
  tenant: string;
  first: { id: string; comment: string };
  retained: { id: string; comment: string };
  denied: { id: string };
  allowedProject: string;
  privateProject: string;
  privateProjectNumber: string;
  deniedProject: string;
  editedComment: string;
}) {
  assert.equal(process.env.SORTSYS_DISPOSABLE_AUTH_TEST, "1");
  const root = process.env.SORTSYS_NATIVE_AUTH_ROOT;
  assert.ok(root);
  const path = join(root, "delivery-role-browser-fixture.json");
  await writeFile(
    path,
    JSON.stringify({
      ...fixture,
      member: { username: memberUsername, password: memberPassword },
    }),
    { mode: 0o600, flag: "wx" },
  );

  try {
    const child = spawn("node", ["scripts/e2e/deliveryRole.browser.mjs", path], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`Delivery role browser test failed: ${signal ?? code}`));
      });
    });
  } finally {
    await rm(path);
  }
}

export async function exerciseNativeDeliveryRole(
  owner: Client,
  peer: Client,
  memberEndpoint: string,
  backup: { operator: Client; tenant: string },
  browserOwner?: BrowserOwner,
) {
  const signal = new AbortController().signal;
  const currentAccount = () => {
    const account = unlockedAccount();
    assert.ok(account);
    return account;
  };
  type Account = ReturnType<typeof currentAccount>;
  const select = (account: Account) =>
    acceptVaultWithKey(account.dataKey, account.vault, account.username, false);
  const admin = currentAccount();

  async function enroll(username: string, invitedWithRole = false) {
    const person = await required(owner.mutate("users.create", {
      username,
      firstName: "Lieferung",
      lastName: "Testkonto",
      email: null,
      phone: null,
      costPerHour: null,
      vacationDaysPerYear: 28,
      contractType: "internal",
      supervisorUserId: null,
    }));
    const invitation = await createMemberInvitation(owner, { id: person.id, username }, {
      ...noCatalogue,
      ...(invitedWithRole ? { roles: [DELIVERY_NOTES_ROLE] } : {}),
    }, signal);

    const transport = createClient(memberEndpoint, username);
    const client = createBusinessClient(transport, { productDriver: duckDriver });
    try {
      await signInMemberInvitation(
        transport, invitation.link, memberPassword, signal,
      );
      const account = currentAccount();

      await select(admin);
      const lease = acquireDataRuntime(owner, signal, duckDriver);
      try {
        await approveMemberInvitation(owner, invitation.link.invitation.id, signal);
      } finally {
        lease.close();
      }

      return {
        account,
        client,
        subject: `user:${person.id}`,
      };
    } catch (error) {
      client.dispose();
      throw error;
    }
  }

  function project(client: Client, title: string) {
    return required(client.mutate("projects.create", { title }));
  }

  async function legacyProject(template: string, title: string) {
    const sample = projectCollection(template);
    const reader = await protectedCollection(owner, sample, signal);
    const original = await reader.get(sample.prefix).then(
      ({ value }) => projectPayload(value, sample.prefix, template),
    ).finally(reader.close);
    assert.ok(original.project);
    assert.deepEqual(original.contacts, []);

    const rowId = newProductRowId();
    const id = publicId(rowId);
    const root = projectCollection(id);

    // Renaming checks the planning audience even without deployments.
    // The new delivery label still has to be provisioned during assignment.
    await provisionOwnedCollections(owner, admin.vault.subject, [
      root,
      projectAccessArea(id, "planning:master-data"),
      deliveryCollection(id),
      deliveryCollection(id, true),
    ], signal);

    const value = {
      ...original,
      project: createBusinessRow("projects", { ...original.project.values, id: rowId, title }),
    };
    const writer = await protectedCollection(owner, root, signal);
    try {
      await writer.inspect();
      const packet = await writer.packet(root.prefix, value);
      await writer.write([packet]);
      return { id, root, value, revision: packet.envelope.revision };
    } finally {
      writer.close();
    }
  }

  function note(client: Client, projectId: string, comment: string) {
    return required(client.mutate("deliveryNotes.create", {
      requestId: crypto.randomUUID(),
      projectId,
      comment,
      effectiveTimestamp: new Date("2026-11-20T07:30:00Z"),
      specialRecords: [{ name: "Montagewinkel", unit: "Stk", amount: 2, pricePerUnit: 12.5 }],
    }));
  }

  async function list(client: Client) {
    const entries = await required(client.query("deliveryNotes.list", {}, fresh));
    return entries.map((item) => item.id).sort();
  }

  console.log("Delivery role: preparing projects and existing notes.");
  const privateProject = "Erste Baustelle – Lieferung";
  const firstComment = "Zwei Montagewinkel";
  const deniedProject = "Nicht freigegebene Lieferung";
  const excluded = await project(peer, deniedProject);
  const existing = await legacyProject(excluded.id, privateProject);
  const beforeAssignment = await required(owner.query("zerotrust.domains.list", undefined, fresh));
  const label = deliveryProjectLabelCollection(existing.id);
  assert.ok(!beforeAssignment.some(({ id }) => id === label.domain));

  const first = await note(owner, existing.id, firstComment);
  const denied = await note(peer, excluded.id, "Nur für die Bauleitung");

  console.log("Delivery role: enrolling a member without the role.");
  const member = await enroll(memberUsername);
  let delegate: Awaited<ReturnType<typeof enroll>> | undefined;
  let editor: Awaited<ReturnType<typeof enroll>> | undefined;
  async function assign(enabled: boolean) {
    const lease = acquireDataRuntime(owner, signal, duckDriver);
    try {
      await changeMemberAccess(owner, member.subject, noCatalogue, signal, {
        actions: {}, roles: { [DELIVERY_NOTES_ROLE]: enabled },
      });
    } finally {
      lease.close();
    }
  }

  try {
    await select(member.account);
    assert.deepEqual(await list(member.client), []);
    assert.ok((await member.client.query("deliveryNotes.get", { id: first.id }, fresh))[1]);

    await select(admin);
    await changeAreaActionAccesses(owner, member.subject, [
      { area: deliveryCollection(excluded.id), patch: { read: false } },
      { area: deliveryCollection(excluded.id, true), patch: { read: false } },
    ], signal);

    if (browserOwner) {
      const allowedProject = "Separat freigegebene Baustelle";
      const retainedComment = "Separat lesbarer Lieferschein";
      const allowed = await project(peer, allowedProject);
      const retained = await note(peer, allowed.id, retainedComment);
      await changeAreaActionAccesses(owner, member.subject, [
        { area: projectCollection(allowed.id), patch: { read: true } },
        { area: deliveryCollection(allowed.id), patch: { read: true } },
        { area: deliveryCollection(allowed.id, true), patch: { read: true } },
      ], signal);

      const editedComment = "Im Browser geprüft";
      console.log("Delivery role: starting the production Chromium workflow.");
      await exerciseBrowser({
        owner: { username: browserOwner.username, password: browserOwner.password },
        tenant: browserOwner.tenant,
        first: { id: first.id, comment: firstComment },
        retained: { id: retained.id, comment: retainedComment },
        denied: { id: denied.id },
        allowedProject,
        privateProject,
        privateProjectNumber: projectNumberFromId(existing.id),
        deniedProject,
        editedComment,
      });

      const persisted = await required(peer.query("deliveryNotes.get", { id: first.id }, fresh));
      assert.equal(persisted.comment, editedComment);
      assert.equal(persisted.specialRecords[0]?.pricePerUnit, 15);
      return;
    }

    console.log("Delivery role: assigning the role with an explicit project denial.");
    await assign(true);

    const reader = await protectedCollection(peer, existing.root, signal);
    try {
      const master = await reader.get(existing.root.prefix);
      assert.deepEqual(master.value, existing.value);
      assert.equal(BigInt(master.envelope.revision), BigInt(existing.revision) + 1n);
    } finally {
      reader.close();
    }

    console.log("Delivery role: provisioning a project after assignment.");
    const laterTitle = "Nach Rollenzuweisung angelegte Baustelle";
    const later = await project(peer, laterTitle);
    const second = await note(owner, later.id, "Lieferung nach Rollenzuweisung");
    console.log("Delivery role: enrolling a member with the role and delegated creation.");
    delegate = await enroll("delivery.creator", true);
    await changeProjectCreation(owner, delegate.subject, true, signal);

    await select(delegate.account);
    assert.ok((await list(delegate.client)).includes(first.id));
    const delegated = await project(delegate.client, "Delegiert angelegte Baustelle");
    const third = await note(delegate.client, delegated.id, "Delegiert erfasste Lieferung");

    console.log("Delivery role: checking list, details, prices and mutation rights.");
    await select(member.account);
    assert.deepEqual(await list(member.client), [first.id, second.id, third.id].sort());
    for (const domain of [
      deliveryCollection(excluded.id).domain,
      deliveryCollection(excluded.id, true).domain,
      projectCollection(existing.id).domain,
      projectCollection(later.id).domain,
      `project:${later.id}:attachment`,
      `project:${delegated.id}:master-data`,
      "catalog:products:master-data",
    ]) {
      assert.ok((await member.client.query("zerotrust.keys.get", { domain, generation: "1" }, fresh))[1]);
    }

    const read = () => required(member.client.query("deliveryNotes.get", { id: first.id }, fresh));
    const before = await read();
    assert.equal(before.specialRecords[0]?.pricePerUnit, 12.5);
    await required(member.client.mutate("deliveryNotes.update", {
      id: first.id,
      expectedRevision: before.revision,
      expectedPriceRevision: before.priceRevision,
      data: { comment: "Geprüfte Menge" },
    }));
    assert.equal((await read()).comment, "Geprüfte Menge");
    assert.equal((await required(member.client.query("deliveryNotes.costs.get", { id: first.id }, fresh))).totalCost, 25);

    console.log("Delivery role: selecting projects without master-data grants.");
    const number = projectNumberFromId(existing.id);
    assert.deepEqual(await member.client.deliveryProjectOptions(number), [
      { id: existing.id, number, title: privateProject },
    ]);
    assert.deepEqual(await member.client.deliveryProjectOptions(deniedProject), []);
    for (const project of [existing, later, delegated]) {
      const label = deliveryProjectLabelCollection(project.id);
      await required(member.client.query("zerotrust.keys.get", {
        domain: label.domain,
        generation: "1",
      }, fresh));
    }

    const created = await note(
      member.client,
      existing.id,
      "Ohne Stammakte erfasste Lieferung",
    );
    const readCreated = () => required(
      member.client.query("deliveryNotes.get", { id: created.id }, fresh),
    );

    const createdDetail = await readCreated();
    await select(admin);
    const catalogueProduct = await required(owner.mutate("products.create", {
      customId: 4711,
      name: "Internes Befestigungsmaterial",
      baseUnit: "Stk",
      otherUnits: { Paket: 12 },
    }));
    await required(owner.mutate("deliveryNotes.update", {
      id: created.id,
      expectedRevision: createdDetail.revision,
      expectedPriceRevision: createdDetail.priceRevision,
      data: {
        records: [{
          productId: catalogueProduct.id,
          quantity: 24,
          unit: "Paket",
          comment: "Zwei ungeöffnete Pakete",
        }],
      },
    }));

    await select(member.account);
    const [unreadableProduct] = await member.client.query("products.get", { id: catalogueProduct.id }, fresh);
    assert.ok(!unreadableProduct, "the delivery role must not open the product catalogue");
    const detail = await readCreated();
    assert.equal(detail.records.length, 1);
    assert.equal(detail.records[0].comment, "Zwei ungeöffnete Pakete");

    console.log("Delivery role: correcting the project while keeping the receipt number and price.");
    const laterNumber = projectNumberFromId(later.id);
    const targets = await member.client.deliveryProjectOptions(laterNumber, true);
    assert.deepEqual(targets, [{ id: later.id, number: laterNumber, title: laterTitle }]);
    assert.deepEqual(await member.client.deliveryProjectOptions(deniedProject, true), []);

    const moveCreated = (projectId: string) =>
      member.client.mutate("deliveryNotes.update", {
        id: created.id,
        expectedRevision: detail.revision,
        expectedPriceRevision: detail.priceRevision,
        data: {
          projectId,
          records: detail.records.map(({ id, productId, quantity, unit }) => ({
            id,
            productId,
            quantity,
            unit,
          })),
        },
      });

    const [, deniedMove] = await moveCreated(excluded.id);
    assert.ok(deniedMove, "the role must not move a note into an explicitly denied project");
    assert.equal((await readCreated()).projectId, existing.id);

    await required(moveCreated(later.id));
    const moved = await readCreated();
    assert.equal(moved.projectId, later.id);
    assert.equal(moved.autoId, detail.autoId);
    assert.equal(moved.specialRecords[0]?.pricePerUnit, 12.5);
    assert.deepEqual(moved.records, detail.records);

    const [, deleteDenied] = await member.client.mutate("deliveryNotes.delete", {
      id: created.id,
      expectedRevision: moved.revision,
    });
    assert.ok(deleteDenied, "permission to move a note does not allow deleting it");
    assert.equal((await list(member.client)).filter((id) => id === created.id).length, 1);

    const snapshot = await required(backup.operator.mutate(
      "admin.storage.snapshots.create",
      { tenant: backup.tenant, operation: crypto.randomUUID() },
    ));

    console.log("Delivery role: publishing a title change by a separately authorized project editor.");
    await select(admin);
    editor = await enroll("delivery.project-editor", false);
    await changeAreaActionAccesses(owner, editor.subject, [{
      area: projectCollection(existing.id),
      patch: { read: true, update: true },
    }], signal);

    const newTitle = "Baustelle nach der Umbenennung";
    await select(editor.account);
    assert.deepEqual(await list(editor.client), []);
    await required(editor.client.mutate("projects.update", {
      id: existing.id,
      data: { title: newTitle },
    }));

    await select(member.account);
    assert.deepEqual(await member.client.deliveryProjectOptions(number), [
      { id: existing.id, number, title: newTitle },
    ]);
    assert.deepEqual(await member.client.deliveryProjectOptions(privateProject), []);
    assert.ok((await member.client.query("projects.get", { id: existing.id }, fresh))[1]);

    console.log("Delivery role: restoring the original title without changing permissions.");
    await select(admin);

    const prepared = await required(peer.mutate("zerotrust.content.prepare", {
      snapshotOperation: snapshot.id,
      operation: crypto.randomUUID(),
    }));
    const approved = await approvePreparedContent(peer, prepared, signal);
    const { review } = await inspectPreparedContent(peer, approved, signal);
    await activatePreparedContent(peer, { ...approved, review }, signal);

    const excludedNote = await required(
      peer.query("deliveryNotes.get", { id: denied.id }, fresh),
    );
    assert.equal(excludedNote.projectId, excluded.id);

    await select(member.account);
    await member.client.clearCache();

    assert.deepEqual(
      await list(member.client),
      [first.id, second.id, third.id, created.id].sort(),
    );
    assert.equal((await read()).specialRecords[0]?.pricePerUnit, 12.5);

    const restoredMove = await readCreated();
    assert.equal(restoredMove.projectId, later.id);
    assert.equal(restoredMove.autoId, detail.autoId);
    assert.equal(restoredMove.specialRecords[0]?.pricePerUnit, 12.5);
    assert.deepEqual(restoredMove.records, detail.records);

    assert.deepEqual(await member.client.deliveryProjectOptions(number), [
      { id: existing.id, number, title: privateProject },
    ]);

    assert.deepEqual(await member.client.deliveryProjectOptions(deniedProject), []);
    const [, excludedError] = await member.client.query(
      "deliveryNotes.get", { id: denied.id }, fresh,
    );
    const [, masterDataError] = await member.client.query(
      "projects.get", { id: existing.id }, fresh,
    );
    assert.ok(excludedError);
    assert.ok(masterDataError);

    console.log("Delivery role: retaining one manual grant and removing the role.");
    await select(admin);
    await changeAreaActionAccesses(owner, member.subject, [
      { area: deliveryCollection(later.id), patch: { read: true } },
      { area: deliveryCollection(later.id, true), patch: { read: true } },
    ], signal);
    await assign(false);
    const revoked = deliveryCollection(existing.id).domain;
    const domains = await required(peer.query("zerotrust.domains.list", undefined, fresh));
    const current = domains.find(({ id }) => id === revoked);
    assert.ok(current && BigInt(current.generation) > 1n && !current.rotationRequired);

    await select(member.account);
    assert.deepEqual(await list(member.client), [second.id, created.id].sort());
    for (const generation of ["1", current.generation]) {
      assert.ok((await member.client.query("zerotrust.keys.get", { domain: revoked, generation }, fresh))[1]);
    }
    assert.ok((await member.client.query("deliveryNotes.get", { id: first.id }, fresh))[1]);
    assert.deepEqual(await member.client.deliveryProjectOptions(number), []);
    for (const project of [existing, later, delegated]) {
      const label = deliveryProjectLabelCollection(project.id);
      const liveLabel = domains.find(({ id }) => id === label.domain);
      assert.ok(liveLabel && BigInt(liveLabel.generation) > 1n && !liveLabel.rotationRequired);
      for (const generation of ["1", liveLabel.generation]) {
        assert.ok((await member.client.query("zerotrust.keys.get", {
          domain: label.domain,
          generation,
        }, fresh))[1]);
      }
    }

    const retained = await required(
      member.client.query("deliveryNotes.get", { id: second.id }, fresh),
    );
    assert.equal(retained.specialRecords[0]?.pricePerUnit, 12.5);

    const [, updateError] = await member.client.mutate("deliveryNotes.update", {
      id: second.id,
      expectedRevision: retained.revision,
      data: { comment: "Keine Bearbeitungsfreigabe mehr" },
    });
    assert.ok(updateError);

    console.log("Delivery role verified: invitation, assignment, existing and new projects, scoped access, prices, writes, and rotation on removal.");
  } finally {
    await select(admin);
    member.client.dispose();
    delegate?.client.dispose();
    editor?.client.dispose();
  }
}

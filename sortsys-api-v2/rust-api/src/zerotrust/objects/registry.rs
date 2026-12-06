//! Public key registry in the tenant's DuckDB file. No decrypted business data
//! or private key is accepted by these procedures.
use super::super::access::MetadataContext;
use super::*;
use crate::{
    auth::{AuthResult, AuthService},
    control::{Transaction, accounts, key},
};
use sortsys_zerotrust::recovery_inventory::{DEFAULT_RECOVERY_LIMITS, RecoveryInventory};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::zerotrust) struct DomainRecord {
    pub id: String,
    pub scope: String,
    pub facet: Facet,
    pub generation: String,
    pub policy_version: String,
    pub sequence: String,
    pub definitions: BTreeMap<String, Vec<String>>,
    pub recipients: BTreeMap<String, BTreeSet<String>>,
}

impl DomainRecord {
    /// The raw counter stays with the current grants. The visible counter
    /// also advances when the tenant selects another content namespace.
    pub(in crate::zerotrust) fn content_sequence(&self, content_number: i64) -> RpcResult<String> {
        let sequence = revision(&self.sequence)?
            .checked_add(content_number)
            .ok_or_else(conflict)?;
        Ok(sequence.to_string())
    }

    pub(in crate::zerotrust) async fn advance_objects(
        &mut self,
        transaction: &mut Transaction,
        content_number: i64,
        staged: bool,
    ) -> RpcResult<()> {
        self.sequence = revision(&self.sequence)?
            .checked_add(1)
            .ok_or_else(conflict)?
            .to_string();
        transaction.put(key("domains", &self.id), self).await?;
        transaction.notify(
            "object",
            &serde_json::json!({
                "domain": self.id,
                "sequence": self.content_sequence(content_number)?,
                "staged": staged,
            }),
        )
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in crate::zerotrust) struct DomainDescriptor {
    pub id: String,
    pub scope: String,
    pub facet: Facet,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::zerotrust) struct RecoveryKeyReference {
    pub domain: String,
    pub generation: String,
    pub authority_generation: String,
}

pub(in crate::zerotrust) fn recovery_key(
    reference: &RecoveryKeyReference,
) -> RpcResult<sortsys_zerotrust::metadata::RecordKey> {
    identifier(&reference.domain)?;
    Ok(key(
        &format!(
            "recovery-inventory-{}",
            revision(&reference.authority_generation)?
        ),
        &format!("{}:{}", reference.domain, padded(&reference.generation)?),
    ))
}

pub(in crate::zerotrust) async fn retained_catalog(
    transaction: &mut Transaction,
) -> RpcResult<Vec<DomainDescriptor>> {
    transaction
        .all("domain-catalog", DEFAULT_RECOVERY_LIMITS.domains as usize)
        .await
}

pub(in crate::zerotrust) async fn catalog(
    transaction: &mut Transaction,
    readable: impl FnMut(&DomainDescriptor) -> bool,
) -> RpcResult<Vec<DomainDescriptor>> {
    let areas: Vec<_> = retained_catalog(transaction)
        .await?
        .into_iter()
        .filter(readable)
        .collect();
    let closed = super::project_lifecycle::closed(
        transaction,
        areas.iter().map(|area| (area.scope.as_str(), area.facet)),
    )
    .await?;
    Ok(areas
        .into_iter()
        .filter(|area| {
            super::project_lifecycle::dependent_project(&area.scope, area.facet)
                .is_none_or(|project| !closed.contains(project))
        })
        .collect())
}
pub(in crate::zerotrust) async fn has_key(
    transaction: &mut Transaction,
    domain: &str,
    generation: &str,
    subject: &str,
) -> RpcResult<bool> {
    let envelope: Option<SealedBox> = transaction
        .read(envelope_key(domain, generation, subject)?)
        .await?;
    let Some(envelope) = envelope else {
        return Ok(false);
    };
    envelope.frame()?;
    if envelope.object != domain
        || envelope.generation != generation
        || envelope.recipient != subject
        || envelope.purpose != "area-key"
    {
        return Err(invalid());
    }
    Ok(true)
}

use super::super::access::{
    MetadataRequest, metadata_context as context, metadata_context_for_domains,
};
fn admin(auth: &AuthResult) -> RpcResult<()> {
    if !auth.is_admin() {
        return Err(forbidden());
    }
    Ok(())
}
fn padded(version: &str) -> RpcResult<String> {
    Ok(format!("{:020}", revision(version)?))
}
pub(in crate::zerotrust) fn definition_key(
    domain: &str,
    generation: &str,
    authority: &str,
) -> RpcResult<sortsys_zerotrust::metadata::RecordKey> {
    identifier(domain)?;
    Ok(key(
        "domain-definitions",
        &format!("{domain}:{}:{}", padded(generation)?, padded(authority)?),
    ))
}
pub(in crate::zerotrust) fn envelope_key(
    domain: &str,
    generation: &str,
    subject: &str,
) -> RpcResult<sortsys_zerotrust::metadata::RecordKey> {
    identifier(domain)?;
    identifier(subject)?;
    Ok(key(
        "key-envelopes",
        &format!("{domain}:{}:{subject}", padded(generation)?),
    ))
}
pub(in crate::zerotrust) async fn domain(
    transaction: &mut Transaction,
    id: &str,
) -> RpcResult<DomainRecord> {
    let record = retained_domain(transaction, id).await?;
    super::project_lifecycle::require_active(transaction, &record.scope, record.facet).await?;
    Ok(record)
}

/// Recovery and technical catalogue verification retain every key reference.
pub(in crate::zerotrust) async fn retained_domain(
    transaction: &mut Transaction,
    id: &str,
) -> RpcResult<DomainRecord> {
    identifier(id)?;
    let record: DomainRecord = transaction
        .read(key("domains", id))
        .await?
        .ok_or_else(not_found)?;
    if record.id != id {
        return Err(invalid());
    }
    super::domain_access::check(transaction, &record).await?;
    Ok(record)
}

pub(in crate::zerotrust) fn domain_keys(id: &str) -> [sortsys_zerotrust::metadata::RecordKey; 2] {
    [key("domains", id), domain_access_key(id)]
}

pub(in crate::zerotrust) fn domain_access_key(id: &str) -> sortsys_zerotrust::metadata::RecordKey {
    super::domain_access::record(id)
}

pub(in crate::zerotrust) async fn publish_domain(
    transaction: &mut Transaction,
    area: &DomainRecord,
) -> RpcResult<()> {
    super::domain_access::publish(transaction, area).await
}

fn authority_key(generation: &str) -> RpcResult<sortsys_zerotrust::metadata::RecordKey> {
    Ok(key("authority-history", &padded(generation)?))
}

pub(in crate::zerotrust) async fn authority_at(
    transaction: &mut Transaction,
    tenant: &str,
    generation: &str,
) -> RpcResult<AuthorityCertificate> {
    let row: AuthorityHistory = transaction
        .read(authority_key(generation)?)
        .await?
        .ok_or_else(not_found)?;
    row.certificate.verify()?;
    if row.certificate.tenant != tenant || row.certificate.generation != generation {
        return Err(invalid());
    }
    Ok(row.certificate)
}
async fn policy_at(
    transaction: &mut Transaction,
    tenant: &str,
    version: &str,
) -> RpcResult<HistoricalPolicy> {
    revision(version)?;
    let policy: SignedPolicy = transaction
        .read(key("policies", version))
        .await?
        .ok_or_else(not_found)?;
    let generation: String = transaction
        .read(key("policy-generations", version))
        .await?
        .ok_or_else(not_found)?;
    let authority = authority_at(transaction, tenant, &generation).await?;
    policy.verify(&sortsys_zerotrust::crypto::signing_public_key(
        &authority.authority_signing_key,
    )?)?;
    if policy.tenant != tenant || policy.version != version {
        return Err(invalid());
    }
    Ok(HistoricalPolicy { generation, policy })
}
fn readers(policy: &SignedPolicy, inherited: &[super::super::wire::Rule]) -> ReaderSets {
    let mut sets = policy_readers(policy.rules.iter().chain(inherited));
    if let Some(suspended) = &policy.suspended {
        for area in sets.values_mut().flat_map(|facets| facets.values_mut()) {
            area.allowed.retain(|subject| !suspended.contains(subject));
        }
    }
    sets
}
fn area_readers(sets: &ReaderSets, area: &DomainRecord) -> BTreeSet<String> {
    effective_readers(sets, &area.scope, area.facet)
        .cloned()
        .collect()
}
pub(in crate::zerotrust) struct RotationChecks {
    current: ReaderSets,
    previous: BTreeMap<String, ReaderSets>,
    pending_assignments: BTreeSet<String>,
}
impl RotationChecks {
    pub(in crate::zerotrust) fn new(guard: &Security) -> Self {
        Self {
            current: readers(&guard.policy, &guard.inherited),
            previous: BTreeMap::new(),
            pending_assignments: BTreeSet::new(),
        }
    }
    pub(in crate::zerotrust) async fn required(
        &mut self,
        transaction: &mut Transaction,
        guard: &Security,
        area: &DomainRecord,
    ) -> RpcResult<bool> {
        let mut current = area_readers(&self.current, area);
        let mut pending_assignment = false;
        if area.generation == "1"
            && let Some(origin) = guard.origins.iter().find(|origin| origin.id == area.id)
            && origin.access.is_none()
            && let Some(assignee) = &origin.assignee
        {
            let canonical = format!("{}:master-data:record", origin.scope);
            if self.pending_assignments.contains(&area.scope)
                || super::persistence::object(transaction, &canonical)
                    .await?
                    .is_none()
            {
                pending_assignment = true;
                self.pending_assignments.insert(area.scope.clone());
                let mut prospective = guard.inherited.clone();
                prospective.push(super::super::wire::Rule {
                    origin: None,
                    subject: assignee.user.clone(),
                    scope: area.scope.clone(),
                    facet: area.facet,
                    actions: vec![Action::Read],
                    effect: super::super::wire::Effect::Allow,
                });
                if guard.policy.allows_with(
                    &prospective,
                    &assignee.user,
                    &area.scope,
                    area.facet,
                    Action::Read,
                ) {
                    current.insert(assignee.user.clone());
                }
            }
        }
        if area.recipients.get(&area.generation) != Some(&current) {
            return Ok(true);
        }
        if pending_assignment {
            return Ok(false);
        }
        if area.policy_version == guard.policy.version {
            return Ok(false);
        }
        if !self.previous.contains_key(&area.policy_version) {
            let policy = policy_at(transaction, &guard.policy.tenant, &area.policy_version).await?;
            self.previous.insert(
                area.policy_version.clone(),
                readers(&policy.policy, &guard.inherited),
            );
        }
        let previous = self
            .previous
            .get(&area.policy_version)
            .ok_or_else(invalid)?;
        Ok(area_readers(previous, area) != current)
    }
}
pub(in crate::zerotrust) fn certified_identity(
    account: &accounts::Account,
    guard: &Security,
) -> RpcResult<Option<IdentityCertificate>> {
    let Some(credential) = &account.credential else {
        return Ok(None);
    };
    if credential.certificate == serde_json::json!({"format": "pending"}) {
        return Ok(None);
    }
    let certificate: IdentityCertificate =
        serde_json::from_value(credential.certificate.clone()).map_err(|_| invalid())?;
    if certificate.tenant != guard.policy.tenant
        || certificate.user != format!("user:{}", Id(account.id).encode())
        || certificate.encryption_key != credential.vault.encryption_key
        || certificate.signing_key != credential.vault.signing_key
    {
        return Err(invalid());
    }
    let generation = revision(&certificate.generation)?;
    if generation < guard.root.generation {
        // Recovery preserves historical authors. Their old certificate grants
        // no live access under the replacement authority.
        return Ok(None);
    }
    if generation != guard.root.generation {
        return Err(invalid());
    }
    certificate.verify(&guard.authority)?;
    Ok(Some(certificate))
}
async fn member_account(
    transaction: &mut Transaction,
    subject: &str,
) -> RpcResult<accounts::Account> {
    let user =
        Id::decode(subject.strip_prefix("user:").ok_or_else(invalid)?).map_err(|_| invalid())?;
    if user.0 <= 0 || format!("user:{}", user.encode()) != subject {
        return Err(invalid());
    }
    let account: accounts::Account = transaction
        .read(accounts::account_key(user.0))
        .await?
        .ok_or_else(forbidden)?;
    if account.id != user.0 {
        return Err(invalid());
    }
    Ok(account)
}
async fn active_member(
    transaction: &mut Transaction,
    guard: &Security,
    subject: &str,
) -> RpcResult<accounts::Account> {
    let account = member_account(transaction, subject).await?;
    if !account.active(chrono::Utc::now())
        || guard
            .policy
            .suspended
            .as_ref()
            .is_some_and(|members| members.iter().any(|member| member == subject))
    {
        return Err(forbidden());
    }
    Ok(account)
}
async fn checked_member(
    transaction: &mut Transaction,
    guard: &Security,
    subject: &str,
) -> RpcResult<IdentityCertificate> {
    let account = active_member(transaction, guard, subject).await?;
    certified_identity(&account, guard)?.ok_or_else(forbidden)
}
pub(in crate::zerotrust) async fn check_member(
    transaction: &mut Transaction,
    guard: &Security,
    expected: &IdentityCertificate,
) -> RpcResult<()> {
    let current = checked_member(transaction, guard, &expected.user).await?;
    if current.encryption_key != expected.encryption_key
        || current.signing_key != expected.signing_key
    {
        return Err(forbidden());
    }
    expected.verify(&guard.authority)?;
    Ok(())
}

/// A signing-key renewal does not invalidate an HPKE envelope when the current
/// certified member still owns its encryption key. The old certificate must
/// belong to the approved identity history, not merely have the same user ID.
pub(in crate::zerotrust) async fn check_encryption_recipient(
    transaction: &mut Transaction,
    guard: &Security,
    expected: &IdentityCertificate,
) -> RpcResult<()> {
    let current = checked_member(transaction, guard, &expected.user).await?;
    if current.encryption_key != expected.encryption_key {
        return Err(forbidden());
    }
    expected.verify(&guard.authority)?;
    let previous: IdentityCertificate = transaction
        .read(super::super::setup::identity_history_key(expected)?)
        .await?
        .ok_or_else(forbidden)?;
    if previous.signature != expected.signature || previous.frame()? != expected.frame()? {
        return Err(forbidden());
    }
    Ok(())
}

/// Both the standalone inventory and the combined access snapshot retain the
/// same visibility and key-rotation checks, inside their caller's transaction.
pub(in crate::zerotrust) async fn list_domains(
    context: &mut super::super::access::MetadataContext,
    selected: Option<&[String]>,
) -> RpcResult<Vec<DomainInfo>> {
    let areas = if let Some(ids) = selected {
        let records = context
            .transaction
            .many::<DomainRecord>(ids.iter().map(|id| key("domains", id)).collect())
            .await?;
        let mut areas = Vec::new();
        for (id, record) in ids.iter().zip(records) {
            if let Some(record) = record {
                if record.id != *id {
                    return Err(invalid());
                }
                areas.push(record);
            }
        }
        areas
    } else {
        context
            .transaction
            .all::<DomainRecord>("domains", DEFAULT_RECOVERY_LIMITS.domains as usize)
            .await?
    };
    let mut result = Vec::new();
    let mut rotation = RotationChecks::new(&context.security);
    context
        .transaction
        .prefetch(
            areas
                .iter()
                .map(|area| domain_access_key(&area.id))
                .collect(),
        )
        .await?;
    let closed = super::project_lifecycle::closed(
        &mut context.transaction,
        areas.iter().map(|area| (area.scope.as_str(), area.facet)),
    )
    .await?;
    for area in areas {
        if super::project_lifecycle::dependent_project(&area.scope, area.facet)
            .is_some_and(|project| closed.contains(project))
        {
            continue;
        }
        super::domain_access::check(&mut context.transaction, &area).await?;
        if context.auth.is_admin()
            || context.security.allows(
                &context.security.subject,
                &area.scope,
                area.facet,
                Action::Read,
            )
        {
            result.push(DomainInfo {
                id: area.id.clone(),
                scope: area.scope.clone(),
                facet: area.facet.name().into(),
                generation: area.generation.clone(),
                rotation_required: rotation
                    .required(&mut context.transaction, &context.security, &area)
                    .await?,
            });
        }
    }
    Ok(result)
}

pub(in crate::zerotrust) fn register(
    builder: ProcedureRegistryBuilder,
    service: Arc<AuthService>,
) -> ProcedureRegistryBuilder {
    let access_snapshot = Arc::clone(&service);
    let access_page = Arc::clone(&service);
    let policy_get = Arc::clone(&service);
    let policy_history = Arc::clone(&service);
    let policy_set = Arc::clone(&service);
    let domains = Arc::clone(&service);
    let domain_set = Arc::clone(&service);
    let domain_batch = Arc::clone(&service);
    let access_publish = Arc::clone(&service);
    let key_inspection = Arc::clone(&service);
    let keys = Arc::clone(&service);
    let key_history = Arc::clone(&service);
    let key_grant = Arc::clone(&service);
    let definitions = Arc::clone(&service);
    let selected_definitions = Arc::clone(&service);
    let directory = Arc::clone(&service);
    let public_identity = Arc::clone(&service);
    let key_authority_get = Arc::clone(&service);
    let key_authority_current = Arc::clone(&service);
    let key_authorities_current = Arc::clone(&service);
    let permission_recipients = Arc::clone(&service);
    let key_authority_register = Arc::clone(&service);
    builder
        .query(
            "zerotrust.identities.recipients",
            move |ctx, input: RecipientPageInput| {
                let service = Arc::clone(&permission_recipients);
                async move { list_permission_recipients(&service, &ctx, input).await }
            },
        )
        .query(
            "zerotrust.keyAuthorities.get",
            move |ctx, input: KeyAuthorityInput| {
                let service = Arc::clone(&key_authority_get);
                async move {
                    let mut context =
                        metadata_context_for_domains(&service, &ctx, Some(&[])).await?;
                    let certificate = load_key_authority(
                        &mut context.transaction,
                        &context.security,
                        &input.reference,
                    )
                    .await?;
                    context.transaction.validate().await?;
                    Ok(certificate)
                }
            },
        )
        .query(
            "zerotrust.keyAuthorities.forArea",
            move |ctx, input: KeyAuthorityAreaInput| {
                let service = Arc::clone(&key_authority_current);
                async move {
                    let mut certificates =
                        current_key_authorities(&service, &ctx, vec![input]).await?;
                    certificates.pop().ok_or_else(invalid)
                }
            },
        )
        .query(
            "zerotrust.keyAuthorities.forAreas",
            move |ctx, input: KeyAuthorityAreasInput| {
                let service = Arc::clone(&key_authorities_current);
                async move { current_key_authorities(&service, &ctx, input.areas).await }
            },
        )
        .mutation(
            "zerotrust.keyAuthorities.register",
            move |ctx, input: KeyAuthoritiesInput| {
                let service = Arc::clone(&key_authority_register);
                async move {
                    if input.authorities.is_empty() || input.authorities.len() > 32 {
                        return Err(invalid());
                    }
                    let mut context =
                        metadata_context_for_domains(&service, &ctx, Some(&[])).await?;
                    admin(&context.auth)?;
                    let mut seen = BTreeSet::new();
                    let mut subjects = BTreeSet::new();
                    for certificate in input.authorities {
                        if !seen.insert(certificate.signature.clone()) {
                            return Err(invalid());
                        }
                        validate_current_key_authority(&mut context, &certificate).await?;
                        store_key_authority(
                            &mut context.transaction,
                            &context.security,
                            &certificate,
                        )
                        .await?;
                        subjects.insert(certificate.holder.user);
                    }
                    for subject in subjects {
                        context
                            .transaction
                            .notify("account", &serde_json::json!({"subject": subject}))?;
                    }
                    context.transaction.commit().await?;
                    Ok(Success { success: true })
                }
            },
        )
        .query(
            "zerotrust.access.snapshot",
            move |ctx, input: AccessInput| {
                let service = Arc::clone(&access_snapshot);
                async move { super::access_inventory::first(&service, &ctx, input).await }
            },
        )
        .query(
            "zerotrust.access.page",
            move |ctx, input: AccessPageInput| {
                let service = Arc::clone(&access_page);
                async move { super::access_inventory::next(&service, &ctx, input).await }
            },
        )
        .query("zerotrust.policy.get", move |ctx, _: ()| {
            let service = Arc::clone(&policy_get);
            async move {
                let context = metadata_context_for_domains(&service, &ctx, Some(&[])).await?;
                context.transaction.validate().await?;
                Ok(context.security.policy)
            }
        })
        .query(
            "zerotrust.policy.getVersion",
            move |ctx, input: PolicyVersionInput| {
                let service = Arc::clone(&policy_history);
                async move {
                    let mut context =
                        metadata_context_for_domains(&service, &ctx, Some(&[])).await?;
                    if revision(&input.version)? > context.security.root.policy_version {
                        return Err(not_found());
                    }
                    let result = policy_at(
                        &mut context.transaction,
                        &context.auth.tenant,
                        &input.version,
                    )
                    .await?;
                    context.transaction.validate().await?;
                    Ok(result)
                }
            },
        )
        .mutation(
            "zerotrust.policy.replace",
            move |ctx, input: SignedPolicy| {
                let service = Arc::clone(&policy_set);
                async move {
                    if input.transaction.is_some() {
                        return Err(invalid());
                    }
                    let mut context = context(&service, &ctx).await?;
                    if input.administration.is_none() {
                        admin(&context.auth)?;
                    }
                    replace_policy(&mut context.transaction, &context.security, &input, false)
                        .await?;
                    context.transaction.commit().await?;
                    Ok(Success { success: true })
                }
            },
        )
        .query("zerotrust.domains.list", move |ctx, _: ()| {
            let service = Arc::clone(&domains);
            async move {
                let mut context = context(&service, &ctx).await?;
                let result = list_domains(&mut context, None).await?;
                context.transaction.validate().await?;
                Ok(result)
            }
        })
        .mutation(
            "zerotrust.domains.put",
            move |ctx, input: DomainDefinition| {
                let service = Arc::clone(&domain_set);
                async move { put_domain(&service, &ctx, input).await }
            },
        )
        .mutation(
            "zerotrust.domains.putMany",
            move |ctx, input: DomainDefinitionsInput| {
                let service = Arc::clone(&domain_batch);
                async move { put_domains(&service, &ctx, input.domains).await }
            },
        )
        .mutation(
            "zerotrust.access.publish",
            move |ctx, input: AccessPublicationInput| {
                let service = Arc::clone(&access_publish);
                async move { publish_access(&service, &ctx, input).await }
            },
        )
        .query(
            "zerotrust.keys.inspect",
            move |ctx, input: KeyInspectionInput| {
                let service = Arc::clone(&key_inspection);
                async move { inspect_keys(&service, &ctx, input).await }
            },
        )
        .query("zerotrust.domains.get", move |ctx, input: KeyInput| {
            let service = Arc::clone(&definitions);
            async move {
                read_domain_selection(&service, &ctx, vec![input])
                    .await?
                    .pop()
                    .ok_or_else(not_found)
            }
        })
        .query(
            "zerotrust.domains.selected",
            move |ctx, input: DomainSelection| {
                let service = Arc::clone(&selected_definitions);
                async move { read_domain_selection(&service, &ctx, input.keys).await }
            },
        )
        .query(
            "zerotrust.keys.history",
            move |ctx, input: KeyHistoryInput| {
                let service = Arc::clone(&key_history);
                async move { read_key_history(&service, &ctx, input).await }
            },
        )
        .query("zerotrust.keys.get", move |ctx, input: KeyInput| {
            let service = Arc::clone(&keys);
            async move {
                identifier(&input.domain)?;
                let mut context = metadata_context_for_domains(
                    &service,
                    &ctx,
                    Some(std::slice::from_ref(&input.domain)),
                )
                .await?;
                let area = domain(&mut context.transaction, &input.domain).await?;
                if !context.security.allows(
                    &context.security.subject,
                    &area.scope,
                    area.facet,
                    Action::Read,
                ) {
                    return Err(forbidden());
                }
                revision(&input.generation)?;
                let envelope: SealedBox = context
                    .transaction
                    .read(envelope_key(
                        &area.id,
                        &input.generation,
                        &context.security.subject,
                    )?)
                    .await?
                    .ok_or_else(not_found)?;
                context.transaction.validate().await?;
                Ok(envelope)
            }
        })
        .mutation("zerotrust.keys.grant", move |ctx, input: KeyGrant| {
            let service = Arc::clone(&key_grant);
            async move { grant_key(&service, &ctx, input).await }
        })
        .query(
            "zerotrust.identities.get",
            move |ctx, input: IdentityInput| {
                let service = Arc::clone(&public_identity);
                async move {
                    let mut context =
                        metadata_context_for_domains(&service, &ctx, Some(&[])).await?;
                    let account = member_account(&mut context.transaction, &input.subject).await?;
                    let suspended = context
                        .security
                        .policy
                        .suspended
                        .as_ref()
                        .is_some_and(|members| members.contains(&input.subject));
                    let certificate = if account.active(chrono::Utc::now()) && !suspended {
                        certified_identity(&account, &context.security)?
                    } else {
                        None
                    };
                    context.transaction.validate().await?;
                    Ok(certificate)
                }
            },
        )
        .query("zerotrust.identities.list", move |ctx, _: ()| {
            let service = Arc::clone(&directory);
            async move {
                let mut context = context(&service, &ctx).await?;
                admin(&context.auth)?;
                let rows = context
                    .transaction
                    .all::<accounts::Account>("accounts", 2000)
                    .await?;
                let mut result = Vec::new();
                for account in rows {
                    if !account.active(chrono::Utc::now()) {
                        continue;
                    }
                    let Some(certificate) = certified_identity(&account, &context.security)? else {
                        continue;
                    };
                    result.push(IdentityInfo {
                        subject: certificate.user.clone(),
                        encryption_key: certificate.encryption_key.clone(),
                        signing_key: certificate.signing_key.clone(),
                        certificate: serde_json::to_value(certificate).map_err(internal)?,
                    });
                }
                context.transaction.validate().await?;
                Ok(result)
            }
        })
        .mutation(
            "zerotrust.identities.certify",
            move |ctx, input: IdentityCertificate| {
                let service = Arc::clone(&service);
                async move { certify_identity(&service, &ctx, input).await }
            },
        )
}

pub(in crate::zerotrust) async fn replace_policy(
    transaction: &mut Transaction,
    guard: &Security,
    input: &SignedPolicy,
    account_change: bool,
) -> RpcResult<()> {
    input.verify(&guard.authority)?;
    if let Some(administration) = &input.administration {
        if account_change {
            return Err(forbidden());
        }
        let actor = checked_member(transaction, guard, &guard.subject).await?;
        if !input.administrative_replacement(&guard.policy, &actor)? {
            return Err(forbidden());
        }
        for profile in &administration.profiles {
            if profile.version == input.version {
                if guard.allows(
                    &profile.subject,
                    &profile.scope,
                    profile.facet,
                    Action::Grant,
                ) {
                    return Err(forbidden());
                }
                checked_member(transaction, guard, &profile.subject).await?;
            }
        }
    }
    if input.tenant != guard.policy.tenant
        || guard.root.policy_version.checked_add(1) != Some(revision(&input.version)?)
        || !account_change
            && input.suspended.as_deref().unwrap_or_default()
                != guard.policy.suspended.as_deref().unwrap_or_default()
    {
        return Err(conflict());
    }
    super::project_lifecycle::require_active_grants(transaction, guard, input).await?;
    publish_policy_version(transaction, guard, input).await
}

/// Advance write admission during an already authorized content switch. The
/// tenant authority cannot use this path to change or flatten the live grants.
pub(in crate::zerotrust) async fn continue_policy(
    transaction: &mut Transaction,
    guard: &Security,
    input: &SignedPolicy,
    binding: &str,
) -> RpcResult<()> {
    input.verify(&guard.authority)?;
    if !input.continues(&guard.policy, binding)? {
        return Err(forbidden());
    }
    publish_policy_version(transaction, guard, input).await
}

async fn publish_policy_version(
    transaction: &mut Transaction,
    guard: &Security,
    input: &SignedPolicy,
) -> RpcResult<()> {
    if input
        .rules
        .iter()
        .any(|rule| !rule.subject.starts_with("user:"))
    {
        return Err(invalid());
    }
    if transaction
        .read::<Value>(key("policies", &input.version))
        .await?
        .is_some()
        || transaction
            .read::<Value>(key("policy-generations", &input.version))
            .await?
            .is_some()
    {
        return Err(conflict());
    }
    let mut root: super::super::setup::RootState = transaction
        .read(super::super::setup::root_key())
        .await?
        .ok_or_else(forbidden)?;
    transaction
        .put_protected(key("policies", &input.version), input)
        .await?;
    transaction
        .put_protected(
            key("policy-generations", &input.version),
            &guard.root.generation.to_string(),
        )
        .await?;
    root.policy_version = input.version.clone();
    super::super::setup::write_root(transaction, &root).await?;
    // The root policy version is the durable rotation marker. Comparing a
    // domain's bound policy with this policy avoids rewriting the inventory
    // in every permission update. Both policies remain signed and immutable.
    transaction.notify("access", &serde_json::json!({"policy": input.version}))
}

async fn certify_identity(
    service: &AuthService,
    request: &RequestContext,
    input: IdentityCertificate,
) -> RpcResult<Success> {
    let mut context = context(service, request).await?;
    admin(&context.auth)?;
    install_identity(&mut context.transaction, &context.security, &input, None).await?;
    context.transaction.commit().await?;
    Ok(Success { success: true })
}

pub(in crate::zerotrust) async fn install_identity(
    transaction: &mut Transaction,
    guard: &Security,
    input: &IdentityCertificate,
    invitation: Option<&str>,
) -> RpcResult<()> {
    input.verify(&guard.authority)?;
    if input.tenant != guard.policy.tenant || input.generation != guard.root.generation.to_string()
    {
        return Err(invalid());
    }
    let user =
        Id::decode(input.user.strip_prefix("user:").ok_or_else(invalid)?).map_err(|_| invalid())?;
    let mut account: accounts::Account = transaction
        .read(accounts::account_key(user.0))
        .await?
        .ok_or_else(forbidden)?;
    if !account.active(chrono::Utc::now())
        || account.credential()?.vault.encryption_key != input.encryption_key
        || account.credential()?.vault.signing_key != input.signing_key
    {
        return Err(invalid());
    }
    // Reapproval under a new tenant authority does not renew roles granted by
    // its predecessor. Reissuing a current certificate preserves current roles.
    let first_certificate = certified_identity(&account, guard)?.is_none();
    if first_certificate {
        account.roles.clear();
    }
    let credential = account.credential_mut()?;
    if (first_certificate || credential.pending_invitation.is_some())
        && let Some(invitation) = invitation
    {
        credential.pending_invitation = Some(invitation.to_owned());
    }
    credential.certificate = serde_json::to_value(input).map_err(internal)?;
    transaction
        .put_protected(accounts::account_key(user.0), &account)
        .await?;
    super::super::setup::append_identity(transaction, input, &guard.authority).await?;
    transaction.notify("account", &serde_json::json!({"subject": input.user}))?;
    Ok(())
}

fn definition_authority_generation<'a>(
    area: &'a DomainRecord,
    generation: &str,
    maximum: i64,
) -> RpcResult<&'a str> {
    revision(generation)?;
    let available = area.definitions.get(generation).ok_or_else(not_found)?;
    let mut selected = None;
    for candidate in available {
        let number = revision(candidate)?;
        if number <= maximum
            && selected
                .as_ref()
                .is_none_or(|(current, _)| number > *current)
        {
            selected = Some((number, candidate));
        }
    }
    let (_, authority_generation) = selected.ok_or_else(not_found)?;
    Ok(authority_generation)
}

pub(in crate::zerotrust) async fn definition_at(
    transaction: &mut Transaction,
    guard: &Security,
    area: &DomainRecord,
    generation: &str,
) -> RpcResult<DomainDefinition> {
    let authority_generation =
        definition_authority_generation(area, generation, guard.root.generation)?;
    let definition: DomainDefinition = transaction
        .read(definition_key(&area.id, generation, authority_generation)?)
        .await?
        .ok_or_else(not_found)?;
    if definition.tenant != guard.policy.tenant
        || definition.id != area.id
        || definition.generation != generation
        || definition.scope != area.scope
        || definition.facet != area.facet
    {
        return Err(invalid());
    }
    let authority = authority_at(transaction, &guard.policy.tenant, authority_generation).await?;
    let signing_key = if let Some(origin) = &definition.creation {
        origin.verify(&sortsys_zerotrust::crypto::signing_public_key(
            &authority.authority_signing_key,
        )?)?;
        sortsys_zerotrust::crypto::signing_public_key(&origin.capability.creator.signing_key)?
    } else if let Some(certificate) = &definition.key_authority {
        certificate.verify(
            &sortsys_zerotrust::key_authorities::KeyAuthorityContext {
                tenant: &definition.tenant,
                generation: authority_generation,
                scope: &definition.scope,
                facet: definition.facet.name(),
                holder: None,
            },
            &sortsys_zerotrust::crypto::signing_public_key(&authority.authority_signing_key)?,
        )?;
        sortsys_zerotrust::crypto::signing_public_key(&certificate.holder.signing_key)?
    } else {
        sortsys_zerotrust::crypto::signing_public_key(&authority.authority_signing_key)?
    };
    verify(&signing_key, &definition.proof, &definition.frame()?)?;
    Ok(definition)
}

/// Check every area and its signed definition against the same current view.
/// Never return partial results when an area is missing or not readable.
async fn read_domain_selection(
    service: &AuthService,
    request: &RequestContext,
    keys: Vec<KeyInput>,
) -> RpcResult<Vec<DomainDefinition>> {
    if keys.is_empty() || keys.len() > 8 {
        return Err(invalid());
    }

    let mut domains = BTreeSet::new();
    for input in &keys {
        identifier(&input.domain)?;
        if !domains.insert(input.domain.clone()) {
            return Err(invalid());
        }
    }

    let domains: Vec<_> = domains.into_iter().collect();
    let mut context = metadata_context_for_domains(service, request, Some(&domains)).await?;
    context
        .transaction
        .prefetch(domains.iter().flat_map(|id| domain_keys(id)).collect())
        .await?;

    let mut areas = Vec::with_capacity(keys.len());
    let mut records = Vec::with_capacity(keys.len() * 2);
    for input in &keys {
        let area = domain(&mut context.transaction, &input.domain).await?;
        if !context.auth.is_admin()
            && !context.security.allows(
                &context.security.subject,
                &area.scope,
                area.facet,
                Action::Read,
            )
        {
            return Err(forbidden());
        }

        let generation = definition_authority_generation(
            &area,
            &input.generation,
            context.security.root.generation,
        )?;
        records.push(definition_key(&area.id, &input.generation, generation)?);
        records.push(authority_key(generation)?);
        areas.push(area);
    }

    context.transaction.prefetch(records).await?;
    let mut definitions = Vec::with_capacity(keys.len());
    for (input, area) in keys.iter().zip(areas) {
        definitions.push(
            definition_at(
                &mut context.transaction,
                &context.security,
                &area,
                &input.generation,
            )
            .await?,
        );
    }

    context.transaction.validate().await?;
    Ok(definitions)
}

/// Read one area's own historical key packages under one current authorization
/// snapshot. Missing recipient copies are explicit; an invalid generation or
/// a concurrent rights change rejects the complete result.
async fn read_key_history(
    service: &AuthService,
    request: &RequestContext,
    input: KeyHistoryInput,
) -> RpcResult<Vec<KeyHistoryEntry>> {
    identifier(&input.domain)?;
    if input.generations.is_empty() || input.generations.len() > 16 {
        return Err(invalid());
    }
    let mut seen = BTreeSet::new();
    for generation in &input.generations {
        revision(generation)?;
        if !seen.insert(generation) {
            return Err(invalid());
        }
    }
    let mut context =
        metadata_context_for_domains(service, request, Some(std::slice::from_ref(&input.domain)))
            .await?;
    context = super::super::content::select_read_view(context, input.prepared.as_ref()).await?;
    let area = domain(&mut context.transaction, &input.domain).await?;
    let guard = &context.security;
    if !guard.allows(&guard.subject, &area.scope, area.facet, Action::Read) {
        return Err(forbidden());
    }
    let mut records = Vec::new();
    let mut authorities = BTreeSet::new();
    for generation in &input.generations {
        let authority_generation =
            definition_authority_generation(&area, generation, guard.root.generation)?;
        records.push(definition_key(&area.id, generation, authority_generation)?);
        records.push(envelope_key(&area.id, generation, &guard.subject)?);
        if authorities.insert(authority_generation) {
            records.push(authority_key(authority_generation)?);
        }
    }
    context.transaction.prefetch(records).await?;
    let mut result = Vec::new();
    for generation in input.generations {
        let definition = definition_at(&mut context.transaction, guard, &area, &generation).await?;
        let envelope: Option<SealedBox> = context
            .transaction
            .read(envelope_key(&area.id, &generation, &guard.subject)?)
            .await?;
        if let Some(envelope) = &envelope
            && (envelope.tenant != guard.policy.tenant
                || envelope.object != area.id
                || envelope.generation != generation
                || envelope.recipient != guard.subject
                || envelope.purpose != "area-key")
        {
            return Err(invalid());
        }
        result.push(KeyHistoryEntry {
            generation,
            definition,
            envelope,
        });
    }
    context.transaction.validate().await?;
    Ok(result)
}

/// A scoped manager can choose confirmed recipients without receiving the
/// account-management directory, technical roles or private personnel fields.
async fn list_permission_recipients(
    service: &AuthService,
    request: &RequestContext,
    input: RecipientPageInput,
) -> RpcResult<PermissionRecipients> {
    identifier(&input.scope)?;
    let mut context = metadata_context_for_domains(service, request, Some(&[])).await?;
    require_key_management(
        &context.security,
        &context.security.subject,
        &input.scope,
        input.facet,
    )?;
    if !context.auth.is_admin() {
        let reference: String = context
            .transaction
            .read(key_authority_holder_key(
                &context.security.root.generation.to_string(),
                &context.security.subject,
                &input.scope,
                input.facet,
            ))
            .await?
            .ok_or_else(forbidden)?;
        let certificate =
            load_key_authority(&mut context.transaction, &context.security, &reference).await?;
        if certificate.scope != input.scope || certificate.facet != input.facet {
            return Err(forbidden());
        }
        validate_key_authority_actor(&mut context, &certificate).await?;
    }
    let page = context
        .transaction
        .scan_with_limit::<i64>(
            "member-directory",
            input.after.map(|id| format!("{:020}", id.0)),
            64,
        )
        .await?;
    let ids = page
        .records
        .into_iter()
        .map(|row| row.value.ok_or_else(invalid))
        .collect::<RpcResult<Vec<_>>>()?;
    let after = if page.after.is_some() {
        Some(Id(*ids.last().ok_or_else(invalid)?))
    } else {
        None
    };
    let accounts = context
        .transaction
        .many::<accounts::Account>(ids.iter().map(|id| accounts::account_key(*id)).collect())
        .await?;
    let mut rows = Vec::new();
    for (id, account) in ids.into_iter().zip(accounts) {
        let account = account.ok_or_else(invalid)?;
        if account.id != id {
            return Err(invalid());
        }
        if !account.active(chrono::Utc::now())
            || context
                .security
                .policy
                .suspended
                .as_ref()
                .is_some_and(|subjects| subjects.contains(&format!("user:{}", Id(id).encode())))
            || certified_identity(&account, &context.security)?.is_none()
        {
            continue;
        }
        rows.push(Id(id));
    }
    context.transaction.validate().await?;
    Ok(PermissionRecipients { rows, after })
}

/// Current certificates share one checked policy snapshot. Prefetching both
/// lookup levels also bounds requests to the separate metadata service.
async fn current_key_authorities(
    service: &AuthService,
    request: &RequestContext,
    areas: Vec<KeyAuthorityAreaInput>,
) -> RpcResult<Vec<Option<KeyAuthority>>> {
    if areas.is_empty() || areas.len() > 32 {
        return Err(invalid());
    }
    for area in &areas {
        identifier(&area.scope)?;
        if let Some(holder) = &area.holder {
            identifier(holder)?;
        }
    }
    let mut context = metadata_context_for_domains(service, request, Some(&[])).await?;
    let generation = context.security.root.generation.to_string();
    let mut seen = BTreeSet::new();
    let mut lookups = Vec::with_capacity(areas.len());
    for area in &areas {
        let subject = area.holder.as_deref().unwrap_or(&context.security.subject);
        if !seen.insert((subject, area.scope.as_str(), area.facet.name())) {
            return Err(invalid());
        }
        if subject != context.security.subject && !context.auth.is_admin() {
            return Err(forbidden());
        }
        require_key_management(&context.security, subject, &area.scope, area.facet)?;
        lookups.push(key_authority_holder_key(
            &generation,
            subject,
            &area.scope,
            area.facet,
        ));
    }
    let references: Vec<Option<String>> = context.transaction.many(lookups).await?;
    for reference in references.iter().flatten() {
        sortsys_zerotrust::crypto::sized::<32>(reference)?;
    }
    context
        .transaction
        .prefetch(
            references
                .iter()
                .flatten()
                .map(|reference| key_authority_record(reference))
                .collect(),
        )
        .await?;
    let mut result = Vec::with_capacity(areas.len());
    for (area, reference) in areas.iter().zip(references) {
        let Some(reference) = reference else {
            result.push(None);
            continue;
        };
        let certificate =
            load_key_authority(&mut context.transaction, &context.security, &reference).await?;
        let subject = area.holder.as_deref().unwrap_or(&context.security.subject);
        let holder = checked_member(&mut context.transaction, &context.security, subject).await?;
        if certificate.holder.signature != holder.signature
            || certificate.scope != area.scope
            || certificate.facet != area.facet
            || certificate.generation != generation
        {
            return Err(forbidden());
        }
        result.push(Some(certificate));
    }
    context.transaction.validate().await?;
    Ok(result)
}

fn require_key_management(
    guard: &Security,
    subject: &str,
    scope: &str,
    facet: Facet,
) -> RpcResult<()> {
    if !guard.allows(subject, scope, facet, Action::Grant)
        || !guard.allows(subject, scope, facet, Action::Read)
    {
        return Err(forbidden());
    }
    Ok(())
}

fn key_authority_holder_key(
    generation: &str,
    subject: &str,
    scope: &str,
    facet: Facet,
) -> sortsys_zerotrust::metadata::RecordKey {
    use sha2::{Digest, Sha256};
    let fields = frame(
        "sortsys/key-authority-holder/v1",
        &[generation, subject, scope, facet.name()],
    );
    key(
        "key-authority-holders",
        &format!(
            "holder:{}",
            super::super::crypto::encode(&Sha256::digest(fields))
        ),
    )
}

fn key_authority_record(reference: &str) -> sortsys_zerotrust::metadata::RecordKey {
    key("key-authorities", &format!("certificate:{reference}"))
}

async fn store_key_authority(
    transaction: &mut Transaction,
    guard: &Security,
    certificate: &KeyAuthority,
) -> RpcResult<()> {
    let reference = certificate.reference()?;
    let record = key_authority_record(&reference);
    if let Some(existing) = transaction.read::<KeyAuthority>(record.clone()).await? {
        if serde_json::to_value(existing).map_err(internal)?
            != serde_json::to_value(certificate).map_err(internal)?
        {
            return Err(invalid());
        }
    } else {
        transaction.put_protected(record, certificate).await?;
    }
    transaction
        .put(
            key_authority_holder_key(
                &guard.root.generation.to_string(),
                &certificate.holder.user,
                &certificate.scope,
                certificate.facet,
            ),
            &reference,
        )
        .await?;
    Ok(())
}

async fn validate_current_key_authority(
    context: &mut MetadataContext,
    certificate: &KeyAuthority,
) -> RpcResult<()> {
    let guard = &context.security;
    certificate.verify(
        &sortsys_zerotrust::key_authorities::KeyAuthorityContext {
            tenant: &guard.policy.tenant,
            generation: &guard.root.generation.to_string(),
            scope: &certificate.scope,
            facet: certificate.facet.name(),
            holder: None,
        },
        &guard.authority,
    )?;
    let holder = checked_member(&mut context.transaction, guard, &certificate.holder.user).await?;
    if holder.signature != certificate.holder.signature {
        return Err(forbidden());
    }
    if !guard.allows(
        &certificate.holder.user,
        &certificate.scope,
        certificate.facet,
        Action::Grant,
    ) || !guard.allows(
        &certificate.holder.user,
        &certificate.scope,
        certificate.facet,
        Action::Read,
    ) {
        return Err(forbidden());
    }
    Ok(())
}

async fn validate_key_authority_actor(
    context: &mut MetadataContext,
    certificate: &KeyAuthority,
) -> RpcResult<()> {
    validate_current_key_authority(context, certificate).await?;
    if certificate.holder.user != context.security.subject {
        return Err(forbidden());
    }
    Ok(())
}

async fn load_key_authority(
    transaction: &mut Transaction,
    guard: &Security,
    reference: &str,
) -> RpcResult<KeyAuthority> {
    sortsys_zerotrust::crypto::sized::<32>(reference)?;
    let certificate: KeyAuthority = transaction
        .read(key_authority_record(reference))
        .await?
        .ok_or_else(not_found)?;
    if certificate.reference()? != reference
        || revision(&certificate.generation)? > guard.root.generation
    {
        return Err(invalid());
    }
    let root = authority_at(transaction, &guard.policy.tenant, &certificate.generation).await?;
    certificate.verify(
        &sortsys_zerotrust::key_authorities::KeyAuthorityContext {
            tenant: &guard.policy.tenant,
            generation: &certificate.generation,
            scope: &certificate.scope,
            facet: certificate.facet.name(),
            holder: None,
        },
        &sortsys_zerotrust::crypto::signing_public_key(&root.authority_signing_key)?,
    )?;
    Ok(certificate)
}

pub(super) async fn key_authority_for_box(
    transaction: &mut Transaction,
    guard: &Security,
    area: &DomainRecord,
    envelope: &SealedBox,
) -> RpcResult<Option<KeyAuthority>> {
    let Some(reference) = envelope.author.strip_prefix("delegate:") else {
        return Ok(None);
    };
    let certificate = load_key_authority(transaction, guard, reference).await?;
    if certificate.scope != area.scope || certificate.facet != area.facet {
        return Err(invalid());
    }
    Ok(Some(certificate))
}

fn capability_key(
    capability: &super::super::creation::CreationCapability,
) -> sortsys_zerotrust::metadata::RecordKey {
    key(
        "creation-capabilities",
        &format!(
            "{}:{}:{}",
            capability.generation, capability.creator.user, capability.namespace
        ),
    )
}
pub(in crate::zerotrust) fn origin_collection(generation: i64) -> String {
    format!("created-areas-{generation}")
}

async fn check_creation(
    transaction: &mut Transaction,
    guard: &Security,
    input: &DomainDefinition,
) -> RpcResult<()> {
    let Some(origin) = &input.creation else {
        return Ok(());
    };
    if let Some(parent) = &origin.parent {
        let registered: Value = transaction
            .read(key(&origin_collection(guard.root.generation), &parent.id))
            .await?
            .ok_or_else(forbidden)?;
        if registered != serde_json::to_value(parent).map_err(internal)? {
            return Err(forbidden());
        }
    }
    if origin.facet != Facet::MasterData {
        let master: super::super::creation::CreationOrigin = transaction
            .read(key(
                &origin_collection(guard.root.generation),
                &format!("{}:master-data", origin.scope),
            ))
            .await?
            .ok_or_else(forbidden)?;
        master.verify(&guard.authority)?;
        if master.tenant != input.tenant
            || master.scope != origin.scope
            || master.facet != Facet::MasterData
            || master.capability.creator.user != guard.subject
            || master.capability.namespace != origin.capability.namespace
        {
            return Err(forbidden());
        }
    }
    if !guard.policy.allows(
        &guard.subject,
        origin.capability.creation_scope()?,
        Facet::MasterData,
        Action::Create,
    ) {
        return Err(forbidden());
    }
    let published: super::super::creation::CreationCapability = transaction
        .read(capability_key(&origin.capability))
        .await?
        .ok_or_else(forbidden)?;
    if serde_json::to_value(published).map_err(internal)?
        != serde_json::to_value(&origin.capability).map_err(internal)?
    {
        return Err(forbidden());
    }
    if origin.access.is_some() {
        return Err(invalid());
    }
    if origin.facet == Facet::Scope && origin.assignee.is_some() {
        let master: super::super::creation::CreationOrigin = transaction
            .read(key(
                &origin_collection(guard.root.generation),
                &format!("{}:master-data", origin.scope),
            ))
            .await?
            .ok_or_else(forbidden)?;
        if serde_json::to_value(&master.assignee).map_err(internal)?
            != serde_json::to_value(&origin.assignee).map_err(internal)?
            || master.capability.signature != origin.capability.signature
        {
            return Err(forbidden());
        }
    }
    for member in origin.recipients() {
        check_member(transaction, guard, member).await?;
    }

    let mut expected: BTreeSet<_> = origin
        .recipients()
        .into_iter()
        .map(|member| member.user.clone())
        .collect();
    if super::super::wire::related_organization_scope(&input.scope, input.facet).is_some() {
        let current_policy = readers(&guard.policy, &[]);
        expected.extend(effective_readers(&current_policy, &input.scope, input.facet).cloned());
    }

    let actual: BTreeSet<_> = input
        .envelopes
        .iter()
        .map(|envelope| envelope.recipient.clone())
        .collect();
    if actual != expected {
        return Err(forbidden());
    }
    Ok(())
}

async fn put_domain(
    service: &AuthService,
    request: &RequestContext,
    input: DomainDefinition,
) -> RpcResult<Success> {
    put_domains(service, request, vec![input]).await
}

async fn put_domains(
    service: &AuthService,
    request: &RequestContext,
    inputs: Vec<DomainDefinition>,
) -> RpcResult<Success> {
    // Each area may store nine recipient envelopes plus integrity witnesses.
    // Keep the definitions and their event hints within the metadata limits.
    if inputs.is_empty() || inputs.len() > 32 {
        return Err(invalid());
    }
    let mut seen = BTreeSet::new();
    for input in &inputs {
        identifier(&input.id)?;
        if !seen.insert(&input.id) {
            return Err(invalid());
        }
    }

    let creation_domains = inputs
        .iter()
        .map(|input| {
            let origin = input.creation.as_ref()?;
            // Creation rules have an exact scope and facet. Parent and
            // master proofs are still observed by check_creation below.
            (input.key_authority.is_none()
                && origin.id == input.id
                && origin.scope == input.scope
                && origin.facet == input.facet)
                .then(|| input.id.clone())
        })
        .collect::<Option<Vec<_>>>();

    let mut retries = 2;
    loop {
        let mut context = if let Some(domains) = &creation_domains {
            MetadataRequest::open(service, request)
                .await?
                .authorize_origins(domains)
                .await?
        } else {
            context(service, request).await?
        };
        prefetch_domain_publication(&mut context, &inputs).await?;

        if !publish_domain_definitions(&mut context, inputs.iter().cloned()).await? {
            context.transaction.validate().await?;
            return Ok(Success { success: true });
        }

        match context.transaction.commit().await {
            // Disjoint creations can race on the shared recovery inventory.
            // Recheck authentication, policy and proofs in a fresh transaction.
            Err(error) if error.code == ErrorCode::Conflict && retries > 0 => retries -= 1,
            Err(error) => return Err(error),
            Ok(_) => return Ok(Success { success: true }),
        }
    }
}

async fn prefetch_domain_publication(
    context: &mut MetadataContext,
    inputs: &[DomainDefinition],
) -> RpcResult<()> {
    let generation = context.security.root.generation.to_string();
    let origins = origin_collection(context.security.root.generation);
    let mut protected = vec![super::super::recovery::inventory::record_key()];
    let mut records = Vec::with_capacity(inputs.len() * 2);
    for input in inputs {
        identifier(&input.id)?;
        records.extend(domain_keys(&input.id));
        records.push(key("domain-catalog", &input.id));
        records.extend(super::project_lifecycle::dependent_root_record(
            &input.scope,
            input.facet,
        ));
        protected.push(domain_access_key(&input.id));
        if let Some(origin) = &input.creation {
            protected.push(key(&origins, &origin.id));
            protected.push(capability_key(&origin.capability));
            if let Some(parent) = &origin.parent {
                protected.push(key(&origins, &parent.id));
            }
            if origin.facet != Facet::MasterData {
                protected.push(key(&origins, &format!("{}:master-data", origin.scope)));
            }
        }
        protected.push(definition_key(&input.id, &input.generation, &generation)?);
        protected.push(recovery_key(&RecoveryKeyReference {
            domain: input.id.clone(),
            generation: input.generation.clone(),
            authority_generation: generation.clone(),
        })?);
        for envelope in &input.envelopes {
            protected.push(envelope_key(
                &input.id,
                &input.generation,
                &envelope.recipient,
            )?);
        }
    }
    context
        .transaction
        .prefetch_with_protected(records, protected)
        .await
}

enum DomainPublication {
    Unchanged,
    Created,
    Rotated,
}

async fn put_domain_in_transaction(
    context: &mut MetadataContext,
    input: DomainDefinition,
) -> RpcResult<DomainPublication> {
    super::project_lifecycle::require_active(&mut context.transaction, &input.scope, input.facet)
        .await?;
    if let Some(certificate) = &input.key_authority {
        validate_key_authority_actor(context, certificate).await?;
    }
    let guard = &context.security;
    if !context.auth.is_admin() && input.creation.is_none() && input.key_authority.is_none() {
        return Err(forbidden());
    }
    let signer = if let Some(origin) = &input.creation {
        if origin.returned.is_some() {
            return Err(invalid());
        }
        origin.verify(&guard.authority)?;
        if origin.tenant != context.auth.tenant
            || origin.capability.generation != guard.root.generation.to_string()
            || origin.capability.creator.user != guard.subject
        {
            return Err(forbidden());
        }
        sortsys_zerotrust::crypto::signing_public_key(&origin.capability.creator.signing_key)?
            .to_vec()
    } else if let Some(certificate) = &input.key_authority {
        sortsys_zerotrust::crypto::signing_public_key(&certificate.holder.signing_key)?.to_vec()
    } else {
        guard.authority.clone()
    };
    verify(&signer, &input.proof, &input.frame()?)?;
    let generation = revision(&input.generation)?;
    if input.tenant != context.auth.tenant || input.policy_version != guard.policy.version {
        return Err(invalid());
    }
    let current: Option<DomainRecord> = context.transaction.read(key("domains", &input.id)).await?;
    if let Some(area) = &current {
        super::domain_access::check(&mut context.transaction, area).await?;
        if area.scope == input.scope
            && area.facet == input.facet
            && area.generation == input.generation
        {
            let saved =
                definition_at(&mut context.transaction, guard, area, &input.generation).await?;
            if serde_json::to_value(saved).map_err(internal)?
                == serde_json::to_value(&input).map_err(internal)?
            {
                return Ok(DomainPublication::Unchanged);
            }
        }
        if input.creation.is_some()
            || area.scope != input.scope
            || area.facet != input.facet
            || revision(&area.generation)?.checked_add(1) != Some(generation)
        {
            return Err(conflict());
        }
    } else if input.key_authority.is_some() {
        return Err(forbidden());
    } else if generation != 1 {
        return Err(conflict());
    }
    check_creation(&mut context.transaction, guard, &input).await?;
    let author = if let Some(certificate) = &input.key_authority {
        certificate.author()?
    } else {
        input
            .creation
            .as_ref()
            .map(super::super::creation::CreationOrigin::author)
            .unwrap_or_else(|| format!("authority:{}", guard.root.generation))
    };
    let mut inherited = guard.inherited.clone();
    if let Some(origin) = &input.creation {
        inherited.extend(origin.rules());
        if let Some(assignee) = &origin.assignee {
            inherited.push(super::super::wire::Rule {
                origin: None,
                subject: assignee.user.clone(),
                scope: origin.scope.clone(),
                facet: origin.facet,
                actions: vec![Action::Read],
                effect: super::super::wire::Effect::Allow,
            });
        }
    }
    let mut recipients = BTreeSet::new();
    for envelope in &input.envelopes {
        if !guard.policy.allows_with(
            &inherited,
            &envelope.recipient,
            &input.scope,
            input.facet,
            Action::Read,
        ) {
            return Err(forbidden());
        }
        check_box(
            envelope,
            &input.tenant,
            &input.id,
            &input.generation,
            &author,
        )?;
        envelope.verify(&signer)?;
        checked_member(&mut context.transaction, guard, &envelope.recipient).await?;
        recipients.insert(envelope.recipient.clone());
    }
    check_box(
        &input.recovery_envelope,
        &input.tenant,
        &input.id,
        &input.generation,
        &author,
    )?;
    input.recovery_envelope.verify(&signer)?;
    if input.recovery_envelope.recipient != format!("recovery:{}", guard.root.generation) {
        return Err(invalid());
    }
    if let Some(certificate) = &input.key_authority {
        store_key_authority(&mut context.transaction, guard, certificate).await?;
    }
    let created = current.is_none();
    if created {
        context
            .transaction
            .put(
                key("domain-catalog", &input.id),
                &DomainDescriptor {
                    id: input.id.clone(),
                    scope: input.scope.clone(),
                    facet: input.facet,
                },
            )
            .await?;
    }
    let mut area = match current {
        Some(mut area) => {
            area.sequence = revision(&area.sequence)?
                .checked_add(1)
                .ok_or_else(conflict)?
                .to_string();
            area.generation = input.generation.clone();
            area.policy_version = input.policy_version.clone();
            area
        }
        None => DomainRecord {
            id: input.id.clone(),
            scope: input.scope.clone(),
            facet: input.facet,
            generation: input.generation.clone(),
            policy_version: input.policy_version.clone(),
            sequence: "1".into(),
            definitions: BTreeMap::new(),
            recipients: BTreeMap::new(),
        },
    };
    area.definitions
        .entry(input.generation.clone())
        .or_default()
        .push(guard.root.generation.to_string());
    area.recipients.insert(input.generation.clone(), recipients);
    let record = definition_key(
        &input.id,
        &input.generation,
        &guard.root.generation.to_string(),
    )?;
    if context
        .transaction
        .read::<DomainDefinition>(record)
        .await?
        .is_some()
    {
        return Err(conflict());
    }
    context
        .transaction
        .put_protected(
            definition_key(
                &input.id,
                &input.generation,
                &guard.root.generation.to_string(),
            )?,
            &input,
        )
        .await?;
    let reference = RecoveryKeyReference {
        domain: input.id.clone(),
        generation: input.generation.clone(),
        authority_generation: guard.root.generation.to_string(),
    };
    context
        .transaction
        .put_protected(recovery_key(&reference)?, &reference)
        .await?;
    for envelope in &input.envelopes {
        context
            .transaction
            .put_protected(
                envelope_key(&input.id, &input.generation, &envelope.recipient)?,
                envelope,
            )
            .await?;
    }
    if let Some(origin) = &input.creation {
        context
            .transaction
            .put_protected(
                key(&origin_collection(guard.root.generation), &input.id),
                origin,
            )
            .await?;
    }
    publish_domain(&mut context.transaction, &area).await?;
    let content_number = super::super::content::content_number(&mut context.transaction).await?;
    context.transaction.notify(
        "domain",
        &serde_json::json!({"domain": input.id, "sequence": area.content_sequence(content_number)?}),
    )?;

    Ok(if created {
        DomainPublication::Created
    } else {
        DomainPublication::Rotated
    })
}

async fn publish_domain_definitions(
    context: &mut MetadataContext,
    definitions: impl IntoIterator<Item = DomainDefinition>,
) -> RpcResult<bool> {
    let mut addition = RecoveryInventory::default();
    let mut access_changed = false;
    for definition in definitions {
        let has_origin = definition.creation.is_some();
        match put_domain_in_transaction(context, definition).await? {
            DomainPublication::Unchanged => continue,
            DomainPublication::Created => addition.domains += 1,
            DomainPublication::Rotated => {}
        }
        addition.key_generations += 1;
        access_changed |= has_origin;
    }

    if addition.key_generations == 0 {
        return Ok(false);
    }

    // The limits are monotonic additions; only the final size of the atomic
    // publication matters. Seal the capacity and catalog checks once.
    super::super::recovery::inventory::reserve_publication(&mut context.transaction, addition)
        .await?;
    super::super::setup::advance_catalog_by(
        &mut context.transaction,
        &context.auth.tenant,
        addition.key_generations,
    )
    .await?;
    if access_changed {
        context.transaction.notify(
            "access",
            &serde_json::json!({"policy": context.security.policy.version}),
        )?;
    }

    Ok(true)
}

async fn grant_key(
    service: &AuthService,
    request: &RequestContext,
    input: KeyGrant,
) -> RpcResult<Success> {
    let mut context = context(service, request).await?;
    if input.key_authority.is_none() {
        admin(&context.auth)?;
    }
    grant_key_in_transaction(&mut context, input).await?;
    context.transaction.commit().await?;
    Ok(Success { success: true })
}

async fn grant_key_in_transaction(context: &mut MetadataContext, input: KeyGrant) -> RpcResult<()> {
    let (author, signer) = if let Some(certificate) = &input.key_authority {
        validate_key_authority_actor(context, certificate).await?;
        (
            certificate.author()?,
            sortsys_zerotrust::crypto::signing_public_key(&certificate.holder.signing_key)?
                .to_vec(),
        )
    } else {
        admin(&context.auth)?;
        (
            format!("authority:{}", context.security.root.generation),
            context.security.authority.clone(),
        )
    };
    let guard = &context.security;
    let mut area = domain(&mut context.transaction, &input.domain).await?;
    if let Some(certificate) = &input.key_authority
        && (certificate.scope != area.scope || certificate.facet != area.facet)
    {
        return Err(forbidden());
    }
    if revision(&input.generation)? > revision(&area.generation)?
        || !area.definitions.contains_key(&input.generation)
        || !guard.allows(
            &input.envelope.recipient,
            &area.scope,
            area.facet,
            Action::Read,
        )
    {
        return Err(forbidden());
    }
    check_box(
        &input.envelope,
        &context.auth.tenant,
        &input.domain,
        &input.generation,
        &author,
    )?;
    input.envelope.verify(&signer)?;
    checked_member(&mut context.transaction, guard, &input.envelope.recipient).await?;
    if let Some(certificate) = &input.key_authority {
        store_key_authority(&mut context.transaction, guard, certificate).await?;
    }
    let mut rotation = RotationChecks::new(guard);
    let previous_rotation = rotation
        .required(&mut context.transaction, guard, &area)
        .await?;
    context
        .transaction
        .put_protected(
            envelope_key(&input.domain, &input.generation, &input.envelope.recipient)?,
            &input.envelope,
        )
        .await?;
    area.recipients
        .entry(input.generation)
        .or_default()
        .insert(input.envelope.recipient.clone());
    let current_rotation = rotation
        .required(&mut context.transaction, guard, &area)
        .await?;
    publish_domain(&mut context.transaction, &area).await?;
    // Historical grants and replacement envelopes do not change the public
    // inventory. Only invalidate it when the advertised rotation state changes.
    if previous_rotation != current_rotation {
        super::super::setup::advance_catalog(&mut context.transaction, &context.auth.tenant)
            .await?;
    }
    context.transaction.notify(
        "account",
        &serde_json::json!({"subject": input.envelope.recipient}),
    )?;
    Ok(())
}

/// Related historical envelopes and replacement generations become visible in
/// one commit. Every grant and definition still uses the current signed policy.
async fn publish_access(
    service: &AuthService,
    request: &RequestContext,
    input: AccessPublicationInput,
) -> RpcResult<Success> {
    revision(&input.policy_version)?;
    let operations = input
        .grants
        .len()
        .checked_add(input.domains.len())
        .ok_or_else(invalid)?;
    if operations == 0 || operations > 32 {
        return Err(invalid());
    }
    let mut grants = BTreeSet::new();
    let mut definitions = BTreeSet::new();
    let mut selected = BTreeSet::new();
    for grant in &input.grants {
        identifier(&grant.domain)?;
        revision(&grant.generation)?;
        identifier(&grant.envelope.recipient)?;
        if !grants.insert((&grant.domain, &grant.generation, &grant.envelope.recipient)) {
            return Err(invalid());
        }
        selected.insert(grant.domain.clone());
    }
    for definition in &input.domains {
        identifier(&definition.id)?;
        if !definitions.insert(&definition.id) {
            return Err(invalid());
        }
        selected.insert(definition.id.clone());
    }
    let selected: Vec<String> = selected.into_iter().collect();
    let mut context = metadata_context_for_domains(service, request, Some(&selected)).await?;
    if context.security.policy.version != input.policy_version {
        return Err(conflict());
    }
    if !input.domains.is_empty() {
        prefetch_domain_publication(&mut context, &input.domains).await?;
    }
    let has_grants = !input.grants.is_empty();
    for grant in input.grants {
        grant_key_in_transaction(&mut context, grant).await?;
    }
    let changed = publish_domain_definitions(&mut context, input.domains).await?;
    if has_grants || changed {
        context.transaction.commit().await?;
    } else {
        context.transaction.validate().await?;
    }
    Ok(Success { success: true })
}

/// Administrators can verify encrypted packets for their actual recipients
/// without impersonating them or obtaining any recipient's private key.
async fn inspect_keys(
    service: &AuthService,
    request: &RequestContext,
    input: KeyInspectionInput,
) -> RpcResult<Vec<SealedBox>> {
    if input.keys.is_empty() || input.keys.len() > 32 {
        return Err(invalid());
    }
    let mut references = BTreeSet::new();
    let mut selected = BTreeSet::new();
    for reference in &input.keys {
        identifier(&reference.domain)?;
        revision(&reference.generation)?;
        identifier(&reference.recipient)?;
        if !references.insert((
            &reference.domain,
            &reference.generation,
            &reference.recipient,
        )) {
            return Err(invalid());
        }
        selected.insert(reference.domain.clone());
    }
    let selected: Vec<String> = selected.into_iter().collect();
    let mut context = metadata_context_for_domains(service, request, Some(&selected)).await?;
    let mut result = Vec::new();
    for reference in input.keys {
        let area = domain(&mut context.transaction, &reference.domain).await?;
        if !context.auth.is_admin() {
            require_key_management(
                &context.security,
                &context.security.subject,
                &area.scope,
                area.facet,
            )?;
        }
        if !context
            .security
            .allows(&reference.recipient, &area.scope, area.facet, Action::Read)
        {
            return Err(forbidden());
        }
        if !area.definitions.contains_key(&reference.generation) {
            return Err(not_found());
        }
        let envelope: SealedBox = context
            .transaction
            .read(envelope_key(
                &reference.domain,
                &reference.generation,
                &reference.recipient,
            )?)
            .await?
            .ok_or_else(not_found)?;
        envelope.frame()?;
        if envelope.tenant != context.auth.tenant
            || envelope.object != reference.domain
            || envelope.generation != reference.generation
            || envelope.recipient != reference.recipient
            || envelope.purpose != "area-key"
        {
            return Err(invalid());
        }
        result.push(envelope);
    }
    context.transaction.validate().await?;
    Ok(result)
}

pub(in crate::zerotrust) fn register_creation(
    builder: ProcedureRegistryBuilder,
    service: Arc<AuthService>,
) -> ProcedureRegistryBuilder {
    use super::super::creation::{
        CapabilityInput, CreationCapability, CreationOrigin, OriginInput,
    };
    let list = Arc::clone(&service);
    let get = Arc::clone(&service);
    let capabilities = Arc::clone(&service);
    let renewals = Arc::clone(&service);
    builder
        .mutation("zerotrust.creations.renew", move |ctx, input| {
            let service = Arc::clone(&renewals);
            async move { super::creation_renewals::renew(&service, &ctx, input).await }
        })
        .query("zerotrust.creations.list", move |ctx, _: ()| {
            let service = Arc::clone(&list);
            async move {
                let context = context(&service, &ctx).await?;
                context.transaction.validate().await?;
                Ok(context.security.origins)
            }
        })
        .query(
            "zerotrust.creations.origin",
            move |ctx, input: OriginInput| {
                let service = Arc::clone(&get);
                async move {
                    identifier(&input.domain)?;
                    let mut context = metadata_context_for_domains(
                        &service,
                        &ctx,
                        Some(std::slice::from_ref(&input.domain)),
                    )
                    .await?;
                    let area = domain(&mut context.transaction, &input.domain).await?;
                    if !context.auth.is_admin()
                        && !context.security.allows(
                            &context.security.subject,
                            &area.scope,
                            area.facet,
                            Action::Read,
                        )
                    {
                        return Err(forbidden());
                    }
                    let result: Option<CreationOrigin> = context
                        .security
                        .origins
                        .into_iter()
                        .find(|origin| origin.id == input.domain);
                    context.transaction.validate().await?;
                    Ok(result)
                }
            },
        )
        .query(
            "zerotrust.creations.capability",
            move |ctx, input: CapabilityInput| {
                let service = Arc::clone(&capabilities);
                async move {
                    let mut context = context(&service, &ctx).await?;
                    let scope = super::super::creation::creation_scope(&input.namespace)?;
                    let inspect_grant = input.subject.is_some() && context.auth.is_admin();
                    let subject = input
                        .subject
                        .as_deref()
                        .unwrap_or(&context.security.subject);
                    let user = subject.strip_prefix("user:").ok_or_else(invalid)?;
                    let user_id = Id::decode(user).map_err(|_| invalid())?;
                    if user_id.0 <= 0 || user_id.encode() != user {
                        return Err(invalid());
                    }
                    if subject != context.security.subject {
                        admin(&context.auth)?;
                    }
                    let permitted = context.security.policy.allows(
                        subject,
                        scope,
                        Facet::MasterData,
                        Action::Create,
                    );
                    let mut result = None;
                    // Administrators can verify a newly stored certificate
                    // before publishing the policy that activates it. Ordinary
                    // members see only their own currently enabled delegation.
                    if permitted || inspect_grant {
                        let record = key(
                            "creation-capabilities",
                            &format!(
                                "{}:{}:{}",
                                context.security.root.generation, subject, input.namespace
                            ),
                        );
                        if let Some(capability) = context
                            .transaction
                            .read::<CreationCapability>(record)
                            .await?
                        {
                            capability.verify(&context.security.authority)?;
                            if capability.tenant != context.auth.tenant
                                || capability.creator.user != subject
                                || capability.generation
                                    != context.security.root.generation.to_string()
                                || capability.namespace != input.namespace
                            {
                                return Err(forbidden());
                            }
                            check_member(
                                &mut context.transaction,
                                &context.security,
                                &capability.creator,
                            )
                            .await?;
                            result = Some(capability);
                        }
                    }
                    context.transaction.validate().await?;
                    Ok(result)
                }
            },
        )
        .mutation(
            "zerotrust.creations.grant",
            move |ctx, input: CreationCapability| {
                let service = Arc::clone(&service);
                async move {
                    let mut context = context(&service, &ctx).await?;
                    admin(&context.auth)?;
                    input.verify(&context.security.authority)?;
                    if input.tenant != context.auth.tenant
                        || input.generation != context.security.root.generation.to_string()
                    {
                        return Err(invalid());
                    }
                    for member in std::iter::once(&input.creator).chain(&input.readers) {
                        check_member(&mut context.transaction, &context.security, member).await?;
                    }
                    context
                        .transaction
                        .put_protected(capability_key(&input), &input)
                        .await?;
                    context.transaction.notify(
                        "access",
                        &serde_json::json!({"policy": context.security.policy.version}),
                    )?;
                    context.transaction.commit().await?;
                    Ok(Success { success: true })
                }
            },
        )
}

#[cfg(test)]
mod key_authority_tests {
    use super::*;

    #[test]
    fn opaque_reference_and_holder_ids_always_have_valid_metadata_prefixes() {
        for byte in 0..=u8::MAX {
            let reference = super::super::super::crypto::encode(&[byte; 32]);
            key_authority_record(&reference).validate().unwrap();
            key_authority_holder_key(
                "1",
                &format!("user:{byte:x}"),
                "catalog:products",
                Facet::MasterData,
            )
            .validate()
            .unwrap();
        }
    }
}

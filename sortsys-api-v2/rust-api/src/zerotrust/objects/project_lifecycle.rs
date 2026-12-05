//! Project closure is derived from the signed canonical tombstone in the
//! selected content view. The per-transaction read also fences racing writes.
use super::super::{
    access::Security,
    creation::CreationOrigin,
    wire::{Effect, Rule, SignedPolicy},
};
use super::{Facet, Id, RpcResult, SaveInput, forbidden, invalid, persistence};
use crate::control::Transaction;
use sortsys_zerotrust::metadata::RecordKey;
use std::collections::{BTreeSet, HashMap, HashSet};

pub(in crate::zerotrust) fn project_scope(scope: &str) -> Option<&str> {
    let rest = scope.strip_prefix("project:")?;
    let (token, _) = rest.split_once(':').unwrap_or((rest, ""));
    let id = Id::decode(token).ok()?;
    if id.0 <= 0 || id.encode() != token {
        return None;
    }
    Some(&scope[.."project:".len() + token.len()])
}

pub(super) fn dependent_project(scope: &str, facet: Facet) -> Option<&str> {
    let project = project_scope(scope)?;
    // Keep the root accessible to authorized readers for signed deletion
    // verification and readback after a lost publication response.
    (project != scope || facet != Facet::MasterData).then_some(project)
}

pub(super) fn deletion(packet: &SaveInput) -> Option<&str> {
    if !packet.envelope.is_tombstone() {
        return None;
    }
    project_root(packet)
}

fn project_root(packet: &SaveInput) -> Option<&str> {
    let envelope = &packet.envelope;
    let root = project_scope(&envelope.scope)?;
    (envelope.facet == Facet::MasterData
        && envelope.scope == root
        && envelope.object == root
        && packet.domain == master_domain(root))
    .then_some(root)
}

fn delivery_label_project(scope: &str, facet: Facet) -> Option<&str> {
    if facet != Facet::MasterData {
        return None;
    }

    let root = scope.strip_suffix(":delivery-project-label")?;
    (project_scope(root) == Some(root)).then_some(root)
}

/// A label can stand in for the master record in a delivery form. Do not
/// publish one for a merely provisioned domain. Initial project creation can
/// supply both records in the same batch; each packet still has its own checks.
pub(super) async fn require_delivery_label_roots(
    transaction: &mut Transaction,
    packets: &[SaveInput],
) -> RpcResult<()> {
    let mut roots = BTreeSet::new();
    for packet in packets {
        let envelope = &packet.envelope;
        if let Some(root) = delivery_label_project(&envelope.scope, envelope.facet) {
            if envelope.object != envelope.scope {
                return Err(invalid());
            }

            roots.insert(root);
        }
    }

    if roots.is_empty() {
        return Ok(());
    }

    for packet in packets {
        if !packet.envelope.is_tombstone() {
            if let Some(root) = project_root(packet) {
                roots.remove(root);
            }
        }
    }

    if roots.is_empty() {
        return Ok(());
    }

    let records = transaction
        .many(roots.iter().map(|root| master_record(root)).collect())
        .await?;
    for (root, record) in roots.into_iter().zip(records) {
        if record.is_none() || deleted(record, root)? {
            return Err(forbidden());
        }
    }

    Ok(())
}

fn master_domain(project: &str) -> String {
    format!("{project}:master-data")
}

fn master_record(project: &str) -> RecordKey {
    persistence::record_key(&master_domain(project), project)
}

pub(in crate::zerotrust) fn root_record_for_domain(domain: &str) -> Option<RecordKey> {
    let project = project_scope(domain)?;
    (domain != master_domain(project)).then(|| master_record(project))
}

pub(super) fn dependent_root_record(scope: &str, facet: Facet) -> Option<RecordKey> {
    dependent_project(scope, facet).map(master_record)
}

fn deleted(record: Option<persistence::ObjectRecord>, project: &str) -> RpcResult<bool> {
    let Some(record) = record else {
        // Creation and backup adoption can provision areas before publishing
        // the master record. Only a terminal root closes the project.
        return Ok(false);
    };

    if record.object != project || record.domain != master_domain(project) {
        return Err(invalid());
    }

    Ok(record.tombstone || record.deleted)
}

pub(super) async fn closed<'a>(
    transaction: &mut Transaction,
    areas: impl Iterator<Item = (&'a str, Facet)>,
) -> RpcResult<BTreeSet<String>> {
    let projects: BTreeSet<_> = areas
        .filter_map(|(scope, facet)| dependent_project(scope, facet))
        .collect();
    closed_roots(transaction, projects).await
}

async fn closed_roots(
    transaction: &mut Transaction,
    projects: BTreeSet<&str>,
) -> RpcResult<BTreeSet<String>> {
    if projects.is_empty() {
        return Ok(BTreeSet::new());
    }

    let records = transaction
        .many(
            projects
                .iter()
                .map(|project| master_record(project))
                .collect(),
        )
        .await?;

    let mut result = BTreeSet::new();
    for (project, record) in projects.into_iter().zip(records) {
        if deleted(record, project)? {
            result.insert(project.to_owned());
        }
    }

    Ok(result)
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct ProjectPermission<'a> {
    project: &'a str,
    subject: &'a str,
    scope: &'a str,
    facet: &'static str,
}

#[derive(Clone, Copy, Default)]
struct Actions {
    allowed: u8,
    denied: u8,
}

impl Actions {
    fn effective(self, inherited: u8) -> u8 {
        (self.allowed | inherited) & !self.denied
    }

    fn adds_to(self, previous: Self, inherited: u8) -> bool {
        self.effective(inherited) & !previous.effective(inherited) != 0
    }
}

fn action_mask(rule: &Rule) -> u8 {
    rule.actions
        .iter()
        .fold(0, |mask, action| mask | action.bit())
}

fn project_permissions(rules: &[Rule]) -> HashMap<ProjectPermission<'_>, Actions> {
    let mut permissions = HashMap::<_, Actions>::new();
    for rule in rules {
        let Some(project) = project_scope(&rule.scope) else {
            continue;
        };

        let actions = permissions
            .entry(ProjectPermission {
                project,
                subject: &rule.subject,
                scope: &rule.scope,
                facet: rule.facet.name(),
            })
            .or_default();
        let mask = action_mask(rule);
        match rule.effect {
            Effect::Allow => actions.allowed |= mask,
            Effect::Deny => actions.denied |= mask,
        }
    }

    permissions
}

fn potentially_expanded_permissions<'a>(
    previous: &'a [Rule],
    next: &'a [Rule],
) -> Vec<(ProjectPermission<'a>, Actions, Actions)> {
    let previous = project_permissions(previous);
    let next = project_permissions(next);
    let permissions: HashSet<_> = previous.keys().chain(next.keys()).collect();

    permissions
        .into_iter()
        .filter_map(|permission| {
            let old = previous.get(permission).copied().unwrap_or_default();
            let new = next.get(permission).copied().unwrap_or_default();
            // Check both cases: a new signed allow, or a removed deny that
            // might uncover an inherited allow even without a new rule.
            (new.adds_to(old, 0) || old.denied & !new.denied != 0).then_some((
                *permission,
                old,
                new,
            ))
        })
        .collect()
}

pub(super) async fn require_active_grants(
    transaction: &mut Transaction,
    guard: &Security,
    next: &SignedPolicy,
) -> RpcResult<()> {
    // Keep existing root readers able to verify the tombstone. A policy that
    // expands access must read the roots in the same transaction as its write.
    let expanded = potentially_expanded_permissions(&guard.policy.rules, &next.rules);
    let projects = expanded.iter().map(|(key, _, _)| key.project).collect();
    let closed = closed_roots(transaction, projects).await?;

    if closed.is_empty() {
        return Ok(());
    }

    // The caller may have loaded origins for only its own visible or touched
    // domains. Use the canonical origins for the closed domains in this policy.
    let generation = guard.root.generation.to_string();
    let collection = format!("created-areas-{generation}");
    let affected: Vec<_> = expanded
        .into_iter()
        .filter(|(key, _, _)| closed.contains(key.project))
        .map(|(key, old, new)| (format!("{}:{}", key.scope, key.facet), key, old, new))
        .collect();
    let domains: BTreeSet<_> = affected
        .iter()
        .map(|(domain, ..)| domain.as_str())
        .collect();

    let records: Vec<Option<CreationOrigin>> = transaction
        .many(
            domains
                .iter()
                .map(|id| crate::control::key(&collection, id))
                .collect(),
        )
        .await?;

    let mut inherited = HashMap::new();
    for (domain, record) in domains.into_iter().zip(records) {
        let Some(origin) = record else {
            continue;
        };

        if origin.id != domain
            || origin.tenant != guard.policy.tenant
            || origin.capability.generation != generation
        {
            return Err(invalid());
        }

        origin.verify(&guard.authority)?;
        inherited.insert(domain, origin.rules());
    }

    for (domain, permission, old, new) in &affected {
        let allowed = inherited
            .get(domain.as_str())
            .into_iter()
            .flatten()
            .filter(|rule| rule.subject == permission.subject)
            .fold(0, |mask, rule| mask | action_mask(rule));

        if new.adds_to(*old, allowed) {
            return Err(forbidden());
        }
    }

    Ok(())
}

pub(in crate::zerotrust) async fn is_active(
    transaction: &mut Transaction,
    scope: &str,
    facet: Facet,
) -> RpcResult<bool> {
    if let Some(project) = dependent_project(scope, facet) {
        let record = transaction.read(master_record(project)).await?;
        return Ok(!deleted(record, project)?);
    }
    Ok(true)
}

pub(super) async fn require_active(
    transaction: &mut Transaction,
    scope: &str,
    facet: Facet,
) -> RpcResult<()> {
    if !is_active(transaction, scope, facet).await? {
        return Err(forbidden());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::zerotrust::wire::Action;

    fn rule(scope: &str, effect: Effect, actions: &[Action]) -> Rule {
        Rule {
            subject: "user:1".into(),
            scope: scope.into(),
            facet: Facet::MasterData,
            actions: actions.to_vec(),
            effect,
            origin: None,
        }
    }

    #[test]
    fn expanded_access_is_compared_per_project_scope() {
        let allow = rule("project:1", Effect::Allow, &[Action::Read, Action::Update]);
        let block_update = rule("project:1", Effect::Deny, &[Action::Update]);
        let previous = [allow.clone(), block_update.clone()];
        let next = [
            block_update.clone(),
            allow,
            rule("project:2:files", Effect::Allow, &[Action::Read]),
            rule("organization", Effect::Allow, &[Action::Read]),
        ];

        let permissions = potentially_expanded_permissions(&previous, &next);
        assert_eq!(permissions.len(), 1);
        let (key, old, new) = permissions[0];
        assert_eq!(key.project, "project:2");
        assert_eq!(key.scope, "project:2:files");
        assert!(new.adds_to(old, 0));
        assert!(!new.adds_to(old, Action::Read.bit()));
        assert!(potentially_expanded_permissions(&previous, &[block_update]).is_empty());
    }

    #[test]
    fn removing_a_deny_only_grants_access_if_it_exposes_an_allow() {
        let denied = rule("project:1", Effect::Deny, &[Action::Read]);
        let previous = [denied];
        let permissions = potentially_expanded_permissions(&previous, &[]);
        assert_eq!(permissions.len(), 1);
        let (_, old, new) = permissions[0];
        assert!(!new.adds_to(old, 0));
        assert!(new.adds_to(old, Action::Read.bit()));
        assert!(!new.adds_to(old, Action::Update.bit()));
    }

    #[test]
    fn canonical_project_facets_share_a_root_without_closing_tombstone_reads() {
        assert_eq!(dependent_project("project:2", Facet::MasterData), None);
        assert_eq!(
            dependent_project("project:2", Facet::Attachment),
            Some("project:2")
        );
        assert_eq!(
            dependent_project("project:2:planning", Facet::MasterData),
            Some("project:2")
        );
        assert!(root_record_for_domain("project:2:master-data").is_none());
        assert_eq!(
            root_record_for_domain("project:2:daily-reports:master-data"),
            Some(master_record("project:2"))
        );
        assert!(root_record_for_domain("project:02:attachment").is_none());
        assert!(root_record_for_domain("commercial:2:attachment").is_none());
    }

    #[test]
    fn delivery_labels_require_the_canonical_project_and_facet() {
        let facet = Facet::MasterData;
        assert_eq!(
            delivery_label_project("project:2:delivery-project-label", facet),
            Some("project:2")
        );

        for scope in [
            "project:02:delivery-project-label",
            "project:2:planning:delivery-project-label",
            "commercial:2:delivery-project-label",
            "project:2:delivery-notes",
        ] {
            assert_eq!(delivery_label_project(scope, facet), None);
        }

        assert_eq!(
            delivery_label_project("project:2:delivery-project-label", Facet::Procurement),
            None
        );
    }
}

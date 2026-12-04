use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

use super::crypto::invalid;
use crate::error::RpcResult;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize, TS)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Facet {
    Scope,
    ContractQuantities,
    Measurement,
    OfferPrices,
    Calculation,
    Procurement,
    Billing,
    MasterData,
    Personnel,
    Attachment,
}
impl Facet {
    pub const ALL: [Self; 10] = [
        Self::Scope,
        Self::ContractQuantities,
        Self::Measurement,
        Self::OfferPrices,
        Self::Calculation,
        Self::Procurement,
        Self::Billing,
        Self::MasterData,
        Self::Personnel,
        Self::Attachment,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Self::Scope => "scope",
            Self::ContractQuantities => "contract-quantities",
            Self::Measurement => "measurement",
            Self::OfferPrices => "offer-prices",
            Self::Calculation => "calculation",
            Self::Procurement => "procurement",
            Self::Billing => "billing",
            Self::MasterData => "master-data",
            Self::Personnel => "personnel",
            Self::Attachment => "attachment",
        }
    }
}

impl AsRef<str> for Facet {
    fn as_ref(&self) -> &str {
        self.name()
    }
}

pub(super) use sortsys_zerotrust::policy::{Action, Effect};

#[derive(Clone, Deserialize, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub(super) struct Rule {
    pub subject: String,
    pub scope: String,
    pub facet: Facet,
    pub actions: Vec<Action>,
    pub effect: Effect,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub origin: Option<RuleOrigin>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize, TS)]
#[serde(rename_all = "kebab-case")]
pub(super) enum RuleOrigin {
    AbsenceDefault,
    OrganizationOffice,
    OrganizationProcurement,
    OrganizationDeliveryNotes,
    ProjectOverview,
    ProjectDocumentation,
    ProjectManagement,
}

type RoleArea = (&'static str, Facet, &'static [Action]);
const DELIVERY_NOTES_ROLE_SCOPE: &str = "all-project-delivery-notes";
const DELIVERY_PROJECT_LABEL_SCOPE: &str = "all-project-delivery-labels";

impl RuleOrigin {
    fn name(self) -> &'static str {
        match self {
            Self::AbsenceDefault => "absence-default",
            Self::OrganizationOffice => "organization-office",
            Self::OrganizationProcurement => "organization-procurement",
            Self::OrganizationDeliveryNotes => "organization-delivery-notes",
            Self::ProjectOverview => "project-overview",
            Self::ProjectDocumentation => "project-documentation",
            Self::ProjectManagement => "project-management",
        }
    }

    fn is_project_role(self) -> bool {
        matches!(
            self,
            Self::ProjectOverview | Self::ProjectDocumentation | Self::ProjectManagement
        )
    }

    fn role_areas(self) -> Option<&'static [RoleArea]> {
        const READ: &[Action] = &[Action::Read];
        const EDIT: &[Action] = &[Action::Read, Action::Create, Action::Update];
        match self {
            Self::AbsenceDefault => None,
            Self::OrganizationOffice => Some(&[
                ("catalog:customers", Facet::MasterData, EDIT),
                ("catalog:contacts", Facet::MasterData, EDIT),
                ("catalog:products", Facet::MasterData, READ),
            ]),
            Self::OrganizationProcurement => Some(&[
                ("catalog:products", Facet::MasterData, EDIT),
                ("catalog:vendors", Facet::MasterData, EDIT),
                ("catalog:products", Facet::Procurement, EDIT),
            ]),
            Self::OrganizationDeliveryNotes => Some(&[
                (DELIVERY_NOTES_ROLE_SCOPE, Facet::MasterData, EDIT),
                (DELIVERY_NOTES_ROLE_SCOPE, Facet::Procurement, EDIT),
                (DELIVERY_PROJECT_LABEL_SCOPE, Facet::MasterData, READ),
            ]),
            Self::ProjectOverview => {
                Some(&[("", Facet::MasterData, READ), ("", Facet::Attachment, READ)])
            }
            Self::ProjectDocumentation => Some(&[
                ("", Facet::MasterData, READ),
                ("", Facet::Attachment, &[Action::Read, Action::Create]),
                ("daily-reports", Facet::MasterData, EDIT),
                ("regie-reports", Facet::MasterData, EDIT),
            ]),
            Self::ProjectManagement => Some(&[
                ("", Facet::MasterData, &[Action::Read, Action::Update]),
                ("", Facet::Attachment, EDIT),
                ("delivery-notes", Facet::MasterData, EDIT),
                ("daily-reports", Facet::MasterData, EDIT),
                ("regie-reports", Facet::MasterData, EDIT),
                ("regie-reports", Facet::Personnel, EDIT),
                ("planning", Facet::MasterData, EDIT),
            ]),
        }
    }
}

#[cfg(test)]
mod role_tests {
    use super::*;

    fn rules_for_role(origin: RuleOrigin, project: Option<&str>) -> Vec<Rule> {
        origin
            .role_areas()
            .unwrap()
            .iter()
            .map(|(area, facet, actions)| {
                let scope = match project {
                    Some(id) if area.is_empty() => format!("project:{id}"),
                    Some(id) => format!("project:{id}:{area}"),
                    None => (*area).into(),
                };
                Rule {
                    subject: "user:4".into(),
                    scope,
                    facet: *facet,
                    actions: actions.to_vec(),
                    effect: Effect::Allow,
                    origin: Some(origin),
                }
            })
            .collect()
    }

    #[test]
    fn organization_roles_require_all_areas_and_only_fixed_actions() {
        let origin = RuleOrigin::OrganizationOffice;
        let mut rules = rules_for_role(origin, None);
        assert!(validate_rule_origins(&rules).is_ok());
        assert!(validate_rule_origins(&rules[..2]).is_err());
        rules.push(rules[0].clone());
        assert!(validate_rule_origins(&rules).is_err());
        rules.pop();
        rules[0].actions.push(Action::Delete);
        assert!(validate_rule_origins(&rules).is_err());
    }

    #[test]
    fn project_roles_require_a_complete_assignment_in_one_canonical_project() {
        let origin = RuleOrigin::ProjectDocumentation;
        let rules = rules_for_role(origin, Some("3"));
        assert!(validate_rule_origins(&rules).is_ok());
        assert!(validate_rule_origins(&rules[1..]).is_err());

        let mut cross_project = rules.clone();
        cross_project[2].scope = "project:5:daily-reports".into();
        assert!(validate_rule_origins(&cross_project).is_err());

        let mut overbroad = rules.clone();
        overbroad[2].facet = Facet::Calculation;
        assert!(validate_rule_origins(&overbroad).is_err());

        let mut invalid_id = rules.clone();
        invalid_id[0].scope = "project:03".into();
        assert!(validate_rule_origins(&invalid_id).is_err());

        let mut two_roles = rules.clone();
        two_roles.extend(rules_for_role(RuleOrigin::ProjectOverview, Some("3")));
        assert!(validate_rule_origins(&two_roles).is_err());

        let mut two_projects = rules;
        two_projects.extend(rules_for_role(RuleOrigin::ProjectOverview, Some("5")));
        assert!(validate_rule_origins(&two_projects).is_ok());
    }
}

pub(super) use sortsys_zerotrust::policy::PolicyTransaction;

#[derive(Clone, Deserialize, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub(super) struct SignedPolicy {
    pub tenant: String,
    pub version: String,
    pub rules: Vec<Rule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub suspended: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub transaction: Option<PolicyTransaction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub administration:
        Option<sortsys_zerotrust::administration::PolicyAdministration<SignedPolicy, Facet>>,
    pub signature: String,
}
impl Rule {
    fn as_protocol(&self) -> sortsys_zerotrust::policy::RuleRef<'_> {
        sortsys_zerotrust::policy::RuleRef {
            subject: &self.subject,
            scope: &self.scope,
            facet: self.facet.name(),
            actions: &self.actions,
            effect: self.effect,
            origin: self.origin.map(RuleOrigin::name),
        }
    }

    fn validate_application_origin(&self) -> RpcResult<Option<RoleBinding<'_>>> {
        if matches!(
            self.scope.as_str(),
            DELIVERY_NOTES_ROLE_SCOPE | DELIVERY_PROJECT_LABEL_SCOPE
        ) && self.origin != Some(RuleOrigin::OrganizationDeliveryNotes)
        {
            return Err(invalid());
        }

        let Some(origin) = self.origin else {
            return Ok(None);
        };
        let subject = self.subject.strip_prefix("user:").ok_or_else(invalid)?;
        if self.effect != Effect::Allow {
            return Err(invalid());
        }
        validate_rule_id(subject)?;
        if let Some(areas) = origin.role_areas() {
            let (group, relative_scope) = if origin.is_project_role() {
                let resource = self.scope.strip_prefix("project:").ok_or_else(invalid)?;
                let (project, module) = resource.split_once(':').unwrap_or((resource, ""));
                validate_rule_id(project)?;
                // Module names must be present when the separator is present.
                if resource.ends_with(':') {
                    return Err(invalid());
                }
                (project, module)
            } else {
                (origin.name(), self.scope.as_str())
            };
            let valid = areas.iter().any(|(scope, facet, actions)| {
                *scope == relative_scope && *facet == self.facet && *actions == self.actions
            });
            if !valid {
                return Err(invalid());
            }
            return Ok(Some(RoleBinding {
                origin,
                group,
                expected: areas.len(),
            }));
        }
        let personnel_read = self.facet == Facet::Scope
            && self.actions.iter().all(|action| *action == Action::Read)
            && self.scope.starts_with("personnel:");
        let scope_prefix = if personnel_read {
            "personnel:"
        } else {
            "absence:"
        };
        let target = self.scope.strip_prefix(scope_prefix).ok_or_else(invalid)?;
        validate_rule_id(target)?;
        for action in &self.actions {
            let permitted = match self.facet {
                Facet::MasterData => {
                    matches!(action, Action::Read | Action::Create | Action::Delete)
                }
                Facet::Personnel => matches!(action, Action::Read | Action::Approve),
                Facet::Scope => personnel_read,
                _ => false,
            };
            if !permitted {
                return Err(invalid());
            }
        }
        Ok(None)
    }
}

fn validate_rule_id(value: &str) -> RpcResult<()> {
    let id = crate::ids::Id::decode(value).map_err(|_| invalid())?;
    if id.0 <= 0 || id.encode() != value {
        return Err(invalid());
    }
    Ok(())
}

/// Delivery notes and the separate, read-only label for a canonical project.
pub(super) fn related_organization_scope(scope: &str, facet: Facet) -> Option<&'static str> {
    let (project, module) = scope.strip_prefix("project:")?.split_once(':')?;
    let role_scope = match (module, facet) {
        ("delivery-notes", Facet::MasterData | Facet::Procurement) => DELIVERY_NOTES_ROLE_SCOPE,
        ("delivery-project-label", Facet::MasterData) => DELIVERY_PROJECT_LABEL_SCOPE,
        _ => return None,
    };

    validate_rule_id(project).ok()?;
    Some(role_scope)
}

pub(super) fn related_delivery_scopes(
    scope: &str,
    facet: Facet,
    action: Action,
) -> [Option<&str>; 2] {
    match related_organization_scope(scope, facet) {
        Some(DELIVERY_PROJECT_LABEL_SCOPE) => {
            let project = scope.strip_suffix(":delivery-project-label");
            match action {
                Action::Read => [project, Some(DELIVERY_PROJECT_LABEL_SCOPE)],
                Action::Update | Action::Grant => [project, None],
                _ => [None, None],
            }
        }
        Some(role_scope) if matches!(action, Action::Read | Action::Create | Action::Update) => {
            [Some(role_scope), None]
        }
        _ => [None, None],
    }
}

struct RoleBinding<'a> {
    origin: RuleOrigin,
    group: &'a str,
    expected: usize,
}

fn validate_rule_origins(rules: &[Rule]) -> RpcResult<()> {
    let mut assignments = HashMap::<_, (RoleBinding<'_>, HashSet<_>)>::new();
    for rule in rules {
        if let Some(binding) = rule.validate_application_origin()? {
            let origin = binding.origin;
            let (first, actual) = assignments
                .entry((&rule.subject, binding.group))
                .or_insert_with(|| (binding, HashSet::new()));
            if first.origin != origin || !actual.insert((&rule.scope, rule.facet.name())) {
                return Err(invalid());
            }
        }
    }
    if assignments
        .values()
        .any(|(binding, actual)| actual.len() != binding.expected)
    {
        return Err(invalid());
    }
    Ok(())
}

impl SignedPolicy {
    fn as_protocol(&self) -> sortsys_zerotrust::policy::PolicyRef<'_> {
        sortsys_zerotrust::policy::PolicyRef {
            tenant: &self.tenant,
            version: &self.version,
            rules: self.rules.iter().map(Rule::as_protocol).collect(),
            suspended: self.suspended.as_deref(),
            transaction: self.transaction.as_ref(),
            administration: self.administration.as_ref().map(|value| {
                sortsys_zerotrust::administration::PolicyAdministrationRef {
                    root: Box::new(value.root.as_protocol()),
                    root_signature: &value.root.signature,
                    profiles: value
                        .profiles
                        .iter()
                        .map(|profile| profile.as_protocol())
                        .collect(),
                    author: &value.author,
                    previous_signature: &value.previous_signature,
                    continuation: value.continuation.as_deref(),
                }
            }),
        }
    }

    fn validate_application_fields(&self) -> RpcResult<()> {
        if let Some(administration) = &self.administration {
            if administration.root.administration.is_some() {
                return Err(invalid());
            }
            // Application-specific rule origins must also be valid in the
            // primary checkpoint, including rules replaced by a profile.
            administration.root.validate_application_fields()?;
        }

        if let Some(subjects) = &self.suspended {
            for subject in subjects {
                let value = subject.strip_prefix("user:").ok_or_else(invalid)?;
                let id = crate::ids::Id::decode(value).map_err(|_| invalid())?;
                if id.0 <= 0 || id.encode() != value {
                    return Err(invalid());
                }
            }
        }

        validate_rule_origins(&self.rules)
    }

    pub fn frame(&self) -> RpcResult<Vec<u8>> {
        self.validate_application_fields()?;

        let policy = self.as_protocol();
        if let Some(administration) = &policy.administration {
            // The outer frame binds the signature, not the root's rule bytes.
            administration.root.frame()?;
        }
        policy.frame().map_err(Into::into)
    }

    pub fn verify(&self, key: &[u8]) -> RpcResult<()> {
        self.validate_application_fields()?;
        self.as_protocol()
            .verify(key, &self.signature)
            .map_err(Into::into)
    }

    pub fn administrative_replacement(
        &self,
        previous: &Self,
        actor: &super::wire::IdentityCertificate,
    ) -> RpcResult<bool> {
        let protocol = self.as_protocol();
        let Some(administration) = protocol.administration.as_ref() else {
            return Ok(false);
        };
        administration
            .replaces(
                &previous.as_protocol(),
                &previous.signature,
                actor,
                &self.version,
            )
            .map_err(Into::into)
    }

    pub fn continues(&self, previous: &Self, binding: &str) -> RpcResult<bool> {
        self.as_protocol()
            .continues(&previous.as_protocol(), &previous.signature, binding)
            .map_err(Into::into)
    }

    pub fn allows(&self, subject: &str, scope: &str, facet: Facet, action: Action) -> bool {
        self.allows_with(&[], subject, scope, facet, action)
    }

    pub fn allows_with(
        &self,
        inherited: &[Rule],
        subject: &str,
        scope: &str,
        facet: Facet,
        action: Action,
    ) -> bool {
        let rules = self.rules.iter().chain(inherited);
        let sources = related_delivery_scopes(scope, facet, action);
        if sources[0].is_none() {
            return sortsys_zerotrust::policy::allows(
                rules.map(Rule::as_protocol),
                self.suspended.as_deref(),
                sortsys_zerotrust::policy::PermissionRequest {
                    subject,
                    scope,
                    facet: facet.name(),
                    action,
                },
            );
        }

        if self
            .suspended
            .as_ref()
            .is_some_and(|subjects| subjects.iter().any(|candidate| candidate == subject))
        {
            return false;
        }

        let mut direct = false;
        let mut related = [(false, false); 2];
        for rule in rules {
            if rule.subject != subject || rule.facet != facet || !rule.actions.contains(&action) {
                continue;
            }
            if rule.scope == scope {
                if rule.effect == Effect::Deny {
                    return false;
                }
                direct = true;
            } else if let Some(index) = sources
                .iter()
                .position(|source| *source == Some(rule.scope.as_str()))
            {
                let (allow, deny) = &mut related[index];
                match rule.effect {
                    Effect::Allow => *allow = true,
                    Effect::Deny => *deny = true,
                }
            }
        }

        direct || related.into_iter().any(|(allow, deny)| allow && !deny)
    }
}

pub(super) use sortsys_zerotrust::protocol::{
    AuthorityCertificate, IdentityCertificate, SealedBox,
};

pub(super) type EncryptedObject = sortsys_zerotrust::protocol::EncryptedObject<Facet>;

#[cfg(test)]
mod policy_frame_tests {
    use super::*;
    use crate::zerotrust::crypto::{HPKE_PUBLIC_KEY_BYTES, encode};
    use ml_dsa::{Keypair, MlDsa87, Signer, SigningKey};
    use sortsys_zerotrust::administration::{AdministrativeProfile, PolicyAdministration};
    use sortsys_zerotrust::crypto::{SIGNATURE_BYTES, SIGNING_PUBLIC_KEY_BYTES};

    #[test]
    fn delegated_frames_validate_primary_rule_origins_and_reject_nested_administration() {
        let certificate = IdentityCertificate {
            tenant: "frame-test".into(),
            generation: "1".into(),
            user: "user:1".into(),
            previous_signature: None,
            encryption_key: encode(&[0; HPKE_PUBLIC_KEY_BYTES]),
            signing_key: encode(&[0; SIGNING_PUBLIC_KEY_BYTES]),
            signature: encode(&[0; SIGNATURE_BYTES]),
        };
        let mut root = SignedPolicy {
            tenant: certificate.tenant.clone(),
            version: "1".into(),
            rules: vec![Rule {
                subject: "user:1".into(),
                scope: "catalog:products".into(),
                facet: Facet::MasterData,
                actions: vec![Action::Read],
                effect: Effect::Allow,
                origin: Some(RuleOrigin::AbsenceDefault),
            }],
            suspended: None,
            transaction: None,
            administration: None,
            signature: certificate.signature.clone(),
        };
        let mut delegated = SignedPolicy {
            tenant: root.tenant.clone(),
            version: "2".into(),
            rules: Vec::new(),
            suspended: None,
            transaction: None,
            administration: Some(sortsys_zerotrust::administration::PolicyAdministration {
                root: Box::new(root.clone()),
                profiles: Vec::new(),
                author: certificate,
                previous_signature: root.signature.clone(),
                continuation: None,
            }),
            signature: root.signature.clone(),
        };
        assert!(delegated.frame().is_err());

        root.rules[0].origin = None;
        *delegated.administration.as_mut().unwrap().root = root.clone();
        assert!(delegated.frame().is_ok());

        delegated.administration.as_mut().unwrap().root.rules[0]
            .actions
            .clear();
        assert!(delegated.frame().is_err());
        *delegated.administration.as_mut().unwrap().root = root;

        let nested = delegated.clone();
        *delegated.administration.as_mut().unwrap().root = nested;
        assert!(delegated.frame().is_err());
    }

    #[test]
    fn policy_verification_keeps_primary_delegated_and_continued_signatures() {
        let authority = SigningKey::<MlDsa87>::from_seed(&[1; 32].into());
        let authority_public = authority.verifying_key().encode();
        let manager = SigningKey::<MlDsa87>::from_seed(&[2; 32].into());
        let mut author = IdentityCertificate {
            tenant: "frame-test".into(),
            generation: "1".into(),
            user: "user:2".into(),
            previous_signature: None,
            encryption_key: encode(&[0; HPKE_PUBLIC_KEY_BYTES]),
            signing_key: encode(manager.verifying_key().encode().as_slice()),
            signature: String::new(),
        };
        author.signature = encode(
            &authority
                .try_sign(&author.frame().unwrap())
                .unwrap()
                .encode()
                .as_slice(),
        );

        let mut primary = SignedPolicy {
            tenant: author.tenant.clone(),
            version: "1".into(),
            rules: vec![Rule {
                subject: author.user.clone(),
                scope: "catalog:products".into(),
                facet: Facet::MasterData,
                actions: vec![Action::Read, Action::Update, Action::Grant],
                effect: Effect::Allow,
                origin: None,
            }],
            suspended: Some(vec!["user:3".into()]),
            transaction: None,
            administration: None,
            signature: String::new(),
        };
        primary.signature = encode(
            &authority
                .try_sign(&primary.frame().unwrap())
                .unwrap()
                .encode()
                .as_slice(),
        );
        primary.verify(&authority_public).unwrap();

        let mut profile = AdministrativeProfile {
            tenant: primary.tenant.clone(),
            root_signature: primary.signature.clone(),
            version: "2".into(),
            subject: "user:4".into(),
            scope: "catalog:products".into(),
            facet: Facet::MasterData,
            actions: vec![Action::Read, Action::Update],
            author: author.clone(),
            signature: String::new(),
        };
        profile.signature = encode(
            &manager
                .try_sign(&profile.as_protocol().frame().unwrap())
                .unwrap()
                .encode()
                .as_slice(),
        );

        let granted = Rule {
            subject: profile.subject.clone(),
            scope: profile.scope.clone(),
            facet: profile.facet,
            actions: profile.actions.clone(),
            effect: Effect::Allow,
            origin: None,
        };
        let denied = Rule {
            actions: vec![Action::Create, Action::Delete, Action::Approve],
            effect: Effect::Deny,
            ..granted.clone()
        };
        let mut delegated = SignedPolicy {
            version: "2".into(),
            rules: vec![primary.rules[0].clone(), granted, denied],
            administration: Some(PolicyAdministration {
                root: Box::new(primary.clone()),
                profiles: vec![profile],
                author,
                previous_signature: primary.signature.clone(),
                continuation: None,
            }),
            ..primary
        };
        delegated.signature = encode(
            &manager
                .try_sign(&delegated.frame().unwrap())
                .unwrap()
                .encode()
                .as_slice(),
        );
        delegated.verify(&authority_public).unwrap();

        let mut reordered = delegated.clone();
        reordered.rules[1].actions.reverse();
        reordered.signature = encode(
            &manager
                .try_sign(&reordered.frame().unwrap())
                .unwrap()
                .encode()
                .as_slice(),
        );
        assert!(reordered.verify(&authority_public).is_err());

        let mut incomplete = delegated.clone();
        incomplete.rules.pop();
        incomplete.signature = encode(
            &manager
                .try_sign(&incomplete.frame().unwrap())
                .unwrap()
                .encode()
                .as_slice(),
        );
        assert!(incomplete.verify(&authority_public).is_err());

        let mut continued = delegated.clone();
        continued.version = "3".into();
        let administration = continued.administration.as_mut().unwrap();
        administration.previous_signature = delegated.signature;
        administration.continuation = Some(encode(&[4; 32]));
        continued.signature = encode(
            &authority
                .try_sign(&continued.frame().unwrap())
                .unwrap()
                .encode()
                .as_slice(),
        );
        continued.verify(&authority_public).unwrap();

        continued.administration.as_mut().unwrap().root.rules[0]
            .actions
            .clear();
        assert!(continued.verify(&authority_public).is_err());
    }
}

#[cfg(test)]
mod object_tombstone_tests {
    use super::*;

    #[test]
    fn browser_tombstones_are_signed_empty_bodies_and_cannot_be_relabelled() {
        let value: serde_json::Value = serde_json::from_str(include_str!(
            "../../tests/fixtures/zerotrust-tombstones.json"
        ))
        .unwrap();
        let key = sortsys_zerotrust::crypto::signing_public_key(value["signer"].as_str().unwrap())
            .unwrap();
        let initial: EncryptedObject = serde_json::from_value(value["initial"].clone()).unwrap();
        let deleted: EncryptedObject = serde_json::from_value(value["deleted"].clone()).unwrap();
        initial.verify(&key).unwrap();
        deleted.verify(&key).unwrap();
        assert!(!initial.is_tombstone());
        assert!(deleted.is_tombstone());
        let mut changed = deleted.clone();
        changed.format = "sortsys-object-v1".into();
        assert!(changed.verify(&key).is_err());
        let mut changed = initial;
        changed.format = "sortsys-object-tombstone-v1".into();
        changed.revision = "2".into();
        assert!(
            changed.frame().is_err(),
            "A deletion cannot carry an arbitrary encrypted payload"
        );
        let mut changed = deleted.clone();
        changed.revision = "1".into();
        assert!(changed.frame().is_err());
        let mut changed = deleted;
        changed.ciphertext = super::super::crypto::encode(&[0; 17]);
        assert!(changed.frame().is_err());
    }
}

//! Review relationships for an exact packet without publishing a new revision.

use std::collections::BTreeSet;

use serde::Deserialize;
use sha2::{Digest, Sha256};
use ts_rs::TS;

use super::{Attestation, CommercialLinks, LinkAddress, conflict, retirement};
use crate::{
    api::Success,
    auth::AuthService,
    control::{Transaction, key},
    error::{RpcResult, forbidden},
    rpc::RequestContext,
    zerotrust::{
        access::{MetadataContext, MetadataRequest},
        content::{PreparedView, select_read_view},
        crypto::{encode, frame, invalid, verify},
        objects::{metadata_object, registry},
        wire::Action,
    },
};

pub(super) async fn reviewed_attestation(
    transaction: &mut Transaction,
    domain: &str,
    object: &str,
    reference: &str,
) -> RpcResult<Option<Attestation>> {
    let proof = transaction
        .read::<Attestation>(reviewed_key(domain, object, reference))
        .await?;
    if proof
        .as_ref()
        .is_some_and(|saved| !saved.applies_to(reference))
    {
        return Err(conflict());
    }

    Ok(proof)
}

// An exact-address review can be reused only for the same ciphertext. Its
// storage is independent of the selected content epoch and its seal.
pub(super) fn reviewed_key(
    domain: &str,
    object: &str,
    reference: &str,
) -> sortsys_zerotrust::metadata::RecordKey {
    let identity = frame(
        "sortsys/commercial-reviewed-object/v1",
        &[domain, object, reference],
    );
    key(
        "commercial-reviewed-links",
        &encode(&Sha256::digest(identity)),
    )
}

#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RelationshipProof {
    domain: String,
    object: String,
    reference: String,
    links: CommercialLinks,
}

impl RelationshipProof {
    fn frame(&self, tenant: &str, statement: &[u8]) -> Vec<u8> {
        frame(
            "sortsys/commercial-legacy-binding/v1",
            &[
                tenant,
                &self.domain,
                &self.object,
                &self.reference,
                &encode(statement),
            ],
        )
    }
}

#[derive(Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub(super) struct ReconcileRelationships {
    proofs: Vec<RelationshipProof>,
    #[ts(optional)]
    prepared: Option<PreparedView>,
}

pub(super) async fn reconcile(
    service: &AuthService,
    request: &RequestContext,
    input: ReconcileRelationships,
) -> RpcResult<Success> {
    if input.proofs.is_empty() || input.proofs.len() > 8 {
        return Err(invalid());
    }

    let mut records = BTreeSet::new();
    let mut domains = BTreeSet::new();
    let mut proofs = Vec::with_capacity(input.proofs.len());
    for proof in &input.proofs {
        let address = LinkAddress::at(&proof.domain, &proof.object).ok_or_else(invalid)?;
        if !records.insert(address.record().key) {
            return Err(invalid());
        }

        domains.insert(proof.domain.clone());
        proofs.push((address, proof));
    }

    let domains: Vec<_> = domains.into_iter().collect();
    let sealed_view = input.prepared.is_some();
    let request = MetadataRequest::open(service, request).await?;
    let context = if sealed_view {
        request.authorize_origins(&domains).await?
    } else {
        request.authorize(Some(&domains)).await?
    };
    if !context.auth.is_admin() {
        return Err(forbidden());
    }

    let mut context = select_read_view(context, input.prepared.as_ref()).await?;
    for (address, proof) in proofs {
        stage(&mut context, &address, proof, sealed_view).await?;
    }

    context.transaction.commit().await?;
    Ok(Success { success: true })
}

async fn stage(
    context: &mut MetadataContext,
    address: &LinkAddress<'_>,
    proof: &RelationshipProof,
    sealed_view: bool,
) -> RpcResult<()> {
    let area = registry::domain(&mut context.transaction, &proof.domain).await?;
    let security = &context.security;
    if !security.allows(&security.subject, &area.scope, area.facet, Action::Read) {
        return Err(forbidden());
    }

    let object = metadata_object(&mut context.transaction, &proof.object)
        .await?
        .filter(|record| !record.deleted && !record.tombstone)
        .ok_or_else(conflict)?;
    if object.reference != proof.reference
        || object.domain != proof.domain
        || object.object != proof.object
    {
        return Err(conflict());
    }

    let envelope = object
        .read_envelope(&context.repository, &context.auth.tenant)
        .await?;
    let packet_hash = envelope.packet_hash()?;
    let (signature, statement) = proof.links.statement(address, &packet_hash)?;
    verify(
        &security.authority,
        signature,
        &proof.frame(&context.auth.tenant, &statement),
    )?;

    let record = address.record();
    let saved = context
        .transaction
        .read::<Attestation>(record.clone())
        .await?;
    // A prepared packet can predate the primary proof. Keep that proof for
    // its own packet and record the reviewed packet under its exact reference.
    let applicable = saved
        .as_ref()
        .filter(|proof| proof.applies_to(&object.reference));
    if let Some(proof) = applicable {
        if !proof.acknowledges(address, &object.reference, &statement)? {
            return Err(conflict());
        }

        return Ok(());
    }

    if let Some(saved) = reviewed_attestation(
        &mut context.transaction,
        &proof.domain,
        &proof.object,
        &object.reference,
    )
    .await?
    {
        if !saved.acknowledges(address, &object.reference, &statement)? {
            return Err(conflict());
        }
        return Ok(());
    }

    if !sealed_view && saved.is_some() {
        return Err(conflict());
    }

    retirement::check_publication(&mut context.transaction, Some(&proof.links)).await?;
    let attestation = Attestation {
        packet_hash,
        reference: object.reference,
        links: proof.links.clone(),
    };

    if sealed_view {
        let record = reviewed_key(&proof.domain, &proof.object, &proof.reference);
        return context
            .transaction
            .put_protected(record, &attestation)
            .await;
    }

    context.transaction.put(record, &attestation).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::zerotrust::commercial_links::FinancialLink;
    use ml_dsa::{Keypair, MlDsa87, Signer, SigningKey};

    #[test]
    fn prepared_reviews_are_unversioned_but_bound_to_the_exact_address_and_ciphertext() {
        let review = reviewed_key("area", "object", "ciphertext");

        assert!(!crate::control::content::collection(&review.collection));
        assert_eq!(review, reviewed_key("area", "object", "ciphertext"));
        assert_ne!(review, reviewed_key("other-area", "object", "ciphertext"));
        assert_ne!(review, reviewed_key("area", "other-object", "ciphertext"));
        assert_ne!(review, reviewed_key("area", "object", "other-ciphertext"));
    }

    #[test]
    fn review_signature_binds_the_tenant_statement_and_ciphertext_reference() {
        let tenant = "tenant";
        let domain = "project:3:billing";
        let object = "immutable:project:3:billing:financial-invoice:4";
        let address = LinkAddress::at(domain, object).unwrap();
        let mut proof = RelationshipProof {
            domain: domain.into(),
            object: object.into(),
            reference: "23".repeat(32),
            links: CommercialLinks::Financial(FinancialLink {
                financial_case: Some("7".into()),
                signature: String::new(),
            }),
        };
        let (_, statement) = proof.links.statement(&address, "original-packet").unwrap();
        let (_, other_statement) = proof.links.statement(&address, "different-packet").unwrap();

        let authority = SigningKey::<MlDsa87>::from_seed(&[81; 32].into());
        let public = authority.verifying_key().encode();
        let review = proof.frame(tenant, &statement);
        let signature = encode(&authority.try_sign(&review).unwrap().encode().as_slice());

        verify(&public, &signature, &review).unwrap();
        assert!(verify(&public, &signature, &statement).is_err());

        let other_tenant_review = proof.frame("other-tenant", &statement);
        assert!(verify(&public, &signature, &other_tenant_review).is_err());

        let other_packet_review = proof.frame(tenant, &other_statement);
        assert!(verify(&public, &signature, &other_packet_review).is_err());

        proof.reference = "32".repeat(32);
        let other_reference_review = proof.frame(tenant, &statement);
        assert!(verify(&public, &signature, &other_reference_review).is_err());
    }
}

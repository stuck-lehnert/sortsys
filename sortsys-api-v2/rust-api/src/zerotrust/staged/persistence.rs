//! Native staging stores only immutable ciphertexts. Authorization and every
//! expected version are checked again in the final shared transaction.
use super::*;
use crate::{
    auth::AuthService,
    zerotrust::{access::metadata_context, objects},
};
use std::collections::BTreeMap;
use tokio::sync::Semaphore;

static STAGING_SIGNATURE_CHECKS: Semaphore = Semaphore::const_new(4);

pub(super) fn register(
    builder: ProcedureRegistryBuilder,
    service: Arc<AuthService>,
) -> ProcedureRegistryBuilder {
    let upload = Arc::clone(&service);
    builder
        .mutation("zerotrust.objects.stage", move |ctx, input: StageInput| {
            let service = Arc::clone(&upload);
            async move { stage(&service, &ctx, input).await }
        })
        .mutation(
            "zerotrust.objects.commit",
            move |ctx, input: CommitInput| {
                let service = Arc::clone(&service);
                async move { commit(&service, &ctx, input).await }
            },
        )
}

async fn check_packet_signatures(input: StageInput, signing_key: Vec<u8>) -> RpcResult<StageInput> {
    // A whole part can contain 64 signatures. Keep those checks off the
    // executor that drives metadata requests, and bound the blocking work.
    let permit = STAGING_SIGNATURE_CHECKS.acquire().await.map_err(internal)?;

    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        for packet in &input.objects {
            identifier(&packet.domain)?;
            identifier(&packet.message_id)?;
            packet.envelope.verify(&signing_key)?;
        }

        Ok(input)
    })
    .await
    .map_err(internal)?
}

async fn stage(
    service: &AuthService,
    request: &RequestContext,
    input: StageInput,
) -> RpcResult<StageResult> {
    if input.objects.is_empty()
        || input.objects.len() > 64
        || input
            .objects
            .iter()
            .map(|packet| packet.envelope.ciphertext.len())
            .sum::<usize>()
            > 22 * 1024 * 1024
    {
        return Err(invalid());
    }

    let mut context = metadata_context(service, request).await?;

    #[cfg(test)]
    let checking = std::time::Instant::now();

    let input = check_packet_signatures(input, context.security.signing_key.clone()).await?;

    let mut areas = BTreeMap::new();
    let mut rotation = objects::registry::RotationChecks::new(&context.security);
    for packet in &input.objects {
        let envelope = &packet.envelope;
        super::super::bootstrap::check_archive_write(
            &mut context,
            &envelope.scope,
            &envelope.revision,
        )
        .await?;
        super::super::immutable::validate_packet(packet)?;
        if let Some(origin) = &packet.migration_origin {
            super::super::bootstrap::require_pending(&mut context).await?;
            origin.verify_authority(envelope, &context.security)?;
        } else if envelope.object.starts_with("legacy-activity:") {
            return Err(invalid());
        }
        if !areas.contains_key(&packet.domain) {
            let area = objects::registry::domain(&mut context.transaction, &packet.domain).await?;
            if rotation
                .required(&mut context.transaction, &context.security, &area)
                .await?
            {
                return Err(objects::conflict());
            }
            areas.insert(packet.domain.clone(), area);
        }
        let area = &areas[&packet.domain];
        if envelope.tenant != context.auth.tenant
            || envelope.author != context.security.subject
            || envelope.scope != area.scope
            || envelope.facet != area.facet
            || envelope.generation != area.generation
            || envelope.policy_version != context.security.policy.version
        {
            return Err(objects::conflict());
        }
        if !context.security.allows(
            &context.security.subject,
            &area.scope,
            area.facet,
            Action::Read,
        ) || ![
            Action::Create,
            Action::Update,
            Action::Delete,
            Action::Approve,
        ]
        .into_iter()
        .any(|action| {
            context
                .security
                .allows(&context.security.subject, &area.scope, area.facet, action)
        }) {
            return Err(forbidden());
        }
        super::super::stock::verify_references(
            &context.security,
            &context.auth.tenant,
            &packet.domain,
            envelope,
            packet.references.as_ref(),
        )?;
    }

    #[cfg(test)]
    tracing::debug!(
        target: "sortsys_api::zerotrust_test::staging",
        packets = input.objects.len(),
        checks_ms = checking.elapsed().as_millis(),
        "Checked staging packets; send metadata validation"
    );
    context.transaction.validate().await?;

    #[cfg(test)]
    tracing::debug!(
        target: "sortsys_api::zerotrust_test::staging",
        packets = input.objects.len(),
        total_ms = checking.elapsed().as_millis(),
        "Metadata validation completed; store staged ciphertext"
    );

    let envelopes = input
        .objects
        .iter()
        .map(|packet| {
            serde_json::to_value(&packet.envelope)
                .map(|value| value.to_string())
                .map_err(internal)
        })
        .collect::<RpcResult<Vec<_>>>()?;
    context.repository.put_ciphertexts(envelopes).await?;
    let encoded = serde_json::to_string(&StagedObjects {
        format: "sortsys-staged-objects-v1".into(),
        tenant: context.auth.tenant,
        subject: context.security.subject,
        objects: input.objects,
    })
    .map_err(internal)?;
    if encoded.len() > crate::quack_store::MAX_CIPHERTEXT_BYTES {
        return Err(invalid());
    }
    Ok(StageResult {
        id: context.repository.put_ciphertext(encoded).await?,
    })
}

async fn commit(
    service: &AuthService,
    request: &RequestContext,
    input: CommitInput,
) -> RpcResult<BatchResult> {
    let mut seen = std::collections::HashSet::new();
    if input.parts.is_empty()
        || input.parts.len() > 2501
        || input
            .parts
            .iter()
            .any(|id| !sortsys_store::valid_id(id) || !seen.insert(id))
    {
        return Err(invalid());
    }
    let context = metadata_context(service, request).await?;
    let mut objects = Vec::new();
    let mut size = 0usize;
    for id in input.parts {
        let encoded = context.repository.ciphertext(&id).await?;
        size = size.checked_add(encoded.len()).ok_or_else(invalid)?;
        if size > 384 * 1024 * 1024 {
            return Err(invalid());
        }
        let staged: StagedObjects = serde_json::from_str(&encoded).map_err(|_| invalid())?;
        if staged.format != "sortsys-staged-objects-v1"
            || staged.tenant != context.auth.tenant
            || staged.subject != context.security.subject
        {
            return Err(forbidden());
        }
        objects.extend(staged.objects);
        if objects.len() > 40_001 {
            return Err(invalid());
        }
    }
    objects::persistence::commit_staged_batch(
        service,
        request,
        BatchInput {
            objects,
            heads: Some(input.heads),
            documents: None,
            live_checkpoints: input.live_checkpoints,
            member: input.member,
            policy: input.policy,
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        error::ErrorCode,
        zerotrust::crypto::{encode, sized},
    };
    use serde_json::{Value, json};

    #[tokio::test]
    async fn staging_signature_worker_returns_exact_packets_and_rejects_tampering() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/zerotrust-immutable-records.json"
        ))
        .unwrap();
        let signer = sized::<32>(fixture["signer"].as_str().unwrap()).unwrap();
        let input = json!({
            "objects": [{
                "domain": "staging-test:master-data",
                "messageId": "staging-test",
                "envelope": fixture["cases"][0]["envelope"],
            }],
        });
        let input: StageInput = serde_json::from_value(input).unwrap();
        let original = serde_json::to_value(&input).unwrap();

        let mut checked = check_packet_signatures(input, signer.to_vec())
            .await
            .unwrap();
        assert_eq!(serde_json::to_value(&checked).unwrap(), original);

        checked.objects[0].envelope.signature = encode(&[0; 64]);
        let rejected = check_packet_signatures(checked, signer.to_vec()).await;
        assert!(matches!(rejected, Err(error) if error.code == ErrorCode::BadRequest));
    }
}

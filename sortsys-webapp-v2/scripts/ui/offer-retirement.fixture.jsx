import React, { useRef, useState } from "react";
import { CommercialOfferDialog } from "../../app/components/CommercialOfferDialog";
import { client } from "../../app/lib/client";
import { I18nProvider } from "../../app/lib/i18n";

export function showOfferRetirement(root, { canRetire }) {
  const offer = {
    id: "34",
    kind: "offer",
    status: "draft",
    reference: "ANG-34",
    title: "Fenstersanierung",
  };
  const proposal = { command: { caseId: offer.id }, title: offer.title };
  const calls = { prepared: 0, submitted: 0 };
  let preparation;
  let settleSubmission;

  window.cryptoFixture.offerRetirement = {
    calls,
    holdPreparation() {
      preparation = Promise.withResolvers();
    },
    releasePreparation: () => preparation.resolve(),
    settleSubmission: (result) => settleSubmission(result),
  };

  function Offer() {
    const [allowed, setAllowed] = useState(canRetire);
    window.cryptoFixture.offerRetirement.setAllowed = setAllowed;

    const [closed, setClosed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const workspace = useRef(null);
    const close = () => setClosed(true);

    if (closed) return null;

    const retirement = {
      async prepare() {
        calls.prepared++;
        setError("");
        await preparation?.promise;
        return proposal;
      },
      async submit(confirmed) {
        if (confirmed !== proposal) throw new Error("Different proposal submitted");

        calls.submitted++;
        setBusy(true);
        const accepted = await new Promise((resolve) => {
          settleSubmission = resolve;
        });
        setBusy(false);

        if (accepted) close();
        else setError("Das Angebot wurde inzwischen geändert.");

        return accepted;
      },
    };

    return (
      <CommercialOfferDialog
        client={client}
        detail={{ case: offer, documents: [], events: [], canManage: true, canRetire: allowed }}
        busy={busy}
        error={error}
        sourceStale={false}
        workspace={workspace}
        onClose={close}
        actions={{ retirement }}
        review={{ pending: false, differences: [], reviewed: false }}
      />
    );
  }

  root.render(<I18nProvider><Offer /></I18nProvider>);
}

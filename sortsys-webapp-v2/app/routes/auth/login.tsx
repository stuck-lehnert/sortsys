import { uiText } from "~/lib/i18n";
import { Unauthenticated } from "~/components/Authenticated";
import type { Route } from "./+types/login";
import { AuthLayout } from "~/components/AuthLayout";
import { MyForm } from "~/components/MyForm";
import { authClient } from "~/lib/authClient";
import { useState } from "react";
import { MyButton } from "~/components/MyButton";
import { Icons } from "~/lib/icons";
import { signInWithPasskey } from "~/lib/crypto/passkeys";
import { signIn } from "~/lib/crypto/session";
import { MyCallout } from "~/components/MyCallout";
import { loginErrorMessage } from "~/lib/loginError";
import { Link } from "react-router";

export function meta({}: Route.MetaArgs) {
  return [{ title: uiText("Anmelden") }];
}

export default Unauthenticated(function () {
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [passkeyErr, setPasskeyErr] = useState<string | null>(null);

  async function passkeyLogin() {
    setPasskeyErr(null);
    setPasskeyLoading(true);
    try {
      await signInWithPasskey(authClient);
    } catch (err) {
      setPasskeyErr(
        (err as Error)?.message || uiText("Passkey-Anmeldung fehlgeschlagen."),
      );
    } finally {
      setPasskeyLoading(false);
    }
  }

  return (
    <AuthLayout title={uiText("Anmelden")}>
      <MyForm
        className="max-w-none"
        onSubmit={async (context) => {
          const values = context.getValues();

          const [username, tenant] = values.username.split("@");
          const password = values.password;

          if (typeof window === "object") {
            window.localStorage.setItem("sortsys.tenant", tenant);
          }

          try {
            await signIn(authClient, { username, tenant, password });
          } catch (error) {
            throw new Error(loginErrorMessage(error));
          }
        }}
      >
        <MyForm.Input
          name="username"
          labelText={uiText("Nutzername")}
          autoComplete="username"
          required
          rules={[
            MyForm.Input.rules.pattern(
              /^[a-zA-Z0-9_\-\.]+\@[a-zA-Z0-9_\-\.]+$/,
            ),
          ]}
        />
        <MyForm.Input
          name="password"
          labelText={uiText("Passwort")}
          autoComplete="current-password"
          type="password"
          required
        />
        <MyForm.SubmitButton>{uiText("Anmelden")}</MyForm.SubmitButton>
        <MyButton
          type="button"
          kind="secondary"
          renderIcon={Icons.Lock}
          loading={passkeyLoading}
          onClick={passkeyLogin}
        >
          {uiText("Mit Passkey anmelden")}
        </MyButton>
        {!!passkeyErr && (
          <MyCallout icon={Icons.Deny} color="red">
            {passkeyErr}
          </MyCallout>
        )}
      </MyForm>
      <Link to="/auth/recovery">
        {uiText("Mandant wiederherstellen", "Recover tenant")}
      </Link>
    </AuthLayout>
  );
});

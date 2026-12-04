import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  register: vi.fn(),
  login: vi.fn(),
  resetPassword: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  Link: () => null,
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/lib/store", () => ({
  useStore: () => ({
    register: mocks.register,
    login: mocks.login,
    resetPassword: mocks.resetPassword,
  }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  isSupabaseConfigured: () => true,
}));

import { AuthPage } from "@/components/AuthPage";

describe("signup email feedback", () => {
  beforeEach(() => {
    mocks.register.mockReset();
    mocks.login.mockReset();
    mocks.resetPassword.mockReset();
    mocks.navigate.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a debounced syntax error with accessible field association", async () => {
    render(<AuthPage mode="signup" />);
    const email = screen.getByLabelText("Email address");

    fireEvent.change(email, { target: { value: "invalid-address" } });

    const feedback = await screen.findByText("Invalid email address.");
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email).toHaveAttribute("aria-describedby", "auth-email-feedback");
    expect(feedback).toHaveAttribute("role", "alert");
    expect(mocks.register).not.toHaveBeenCalled();
  });

  it("does not show duplicate or syntax feedback for empty or valid email input", async () => {
    render(<AuthPage mode="signup" />);
    const email = screen.getByLabelText("Email address");

    expect(email).toHaveValue("");
    expect(screen.queryByText("Invalid email address.")).not.toBeInTheDocument();
    expect(screen.queryByText(/may already be registered/)).not.toBeInTheDocument();

    fireEvent.change(email, { target: { value: "analyst@example.org" } });
    await new Promise((resolve) => window.setTimeout(resolve, 350));

    expect(screen.queryByText("Invalid email address.")).not.toBeInTheDocument();
    expect(screen.queryByText(/may already be registered/)).not.toBeInTheDocument();
  });

  it("clears stale email validation as soon as the user edits the address", async () => {
    render(<AuthPage mode="signup" />);
    const email = screen.getByLabelText("Email address");

    fireEvent.change(email, { target: { value: "invalid-address" } });
    await screen.findByText("Invalid email address.");
    fireEvent.change(email, { target: { value: "analyst@example.org" } });

    expect(screen.queryByText("Invalid email address.")).not.toBeInTheDocument();
    await waitFor(() => expect(email).not.toHaveAttribute("aria-invalid", "true"));
  });

  it("shows possible-existing feedback inline and blocks repeat submissions for case variants", async () => {
    mocks.register.mockResolvedValue({
      user: null,
      emailMayBeRegistered: true,
    });
    render(<AuthPage mode="signup" />);
    const email = screen.getByLabelText("Email address");
    const name = screen.getByLabelText("Name");
    const password = screen.getByLabelText("Password");
    const form = email.closest("form");
    if (!form) throw new Error("Signup form was not rendered.");

    fireEvent.change(name, { target: { value: "Researcher" } });
    fireEvent.change(email, { target: { value: "  Existing@Example.org " } });
    fireEvent.change(password, { target: { value: "valid-password" } });
    fireEvent.submit(form);

    const feedback = await screen.findByText(
      "This email may already be registered. Try signing in or resetting your password.",
    );
    expect(feedback).toHaveAttribute("role", "status");
    expect(email).toHaveAttribute("aria-describedby", "auth-email-feedback");
    expect(mocks.register).toHaveBeenCalledTimes(1);
    expect(mocks.register).toHaveBeenCalledWith(
      "existing@example.org",
      "valid-password",
      "Researcher",
      "scientist",
    );

    fireEvent.change(email, { target: { value: "EXISTING@example.org" } });
    fireEvent.submit(form);
    expect(await screen.findByText(/may already be registered/)).toBeInTheDocument();
    expect(mocks.register).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/check your inbox for a verification link to finish/)).toBeNull();
  });

  it("preserves confirmation guidance for a genuine new registration", async () => {
    mocks.register.mockResolvedValue({
      user: {
        id: "new-user",
        name: "Researcher",
        provider: "supabase",
        emailConfirmed: false,
      },
      emailConfirmationRequired: true,
    });
    render(<AuthPage mode="signup" />);
    const email = screen.getByLabelText("Email address");
    const form = email.closest("form");
    if (!form) throw new Error("Signup form was not rendered.");

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Researcher" } });
    fireEvent.change(email, { target: { value: "new@example.org" } });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "valid-password" },
    });
    fireEvent.submit(form);

    expect(
      await screen.findByText(
        "Check your inbox for a verification link to finish creating your account.",
      ),
    ).toBeInTheDocument();
    expect(mocks.register).toHaveBeenCalledTimes(1);
  });

  it("disables registration and ignores repeated submissions while the request is pending", async () => {
    let finishRegistration!: (result: { user: null; emailMayBeRegistered: true }) => void;
    mocks.register.mockReturnValue(
      new Promise((resolve) => {
        finishRegistration = resolve;
      }),
    );
    render(<AuthPage mode="signup" />);
    const email = screen.getByLabelText("Email address");
    const form = email.closest("form");
    if (!form) throw new Error("Signup form was not rendered.");

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Researcher" } });
    fireEvent.change(email, { target: { value: "analyst@example.org" } });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "valid-password" },
    });
    fireEvent.submit(form);

    expect(screen.getByRole("button", { name: /please wait/i })).toBeDisabled();
    fireEvent.submit(form);
    expect(mocks.register).toHaveBeenCalledTimes(1);

    finishRegistration({ user: null, emailMayBeRegistered: true });
    expect(await screen.findByText(/may already be registered/)).toBeInTheDocument();
  });
});

import { Logo } from "./Logo";
import styles from "./Onboarding.module.css";

export function OnboardingHeader({ step, total = 2 }: { step: number; total?: number }) {
  return (
    <header className={styles.header}>
      <Logo />
      <div
        className={styles.progress}
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={1}
        aria-valuemax={total}
        aria-valuenow={step}
      >
        {Array.from({ length: total }, (_, i) => (
          <span key={i} data-done={i < step} />
        ))}
      </div>
      <span className={styles.stepLabel}>
        Step {step} of {total}
      </span>
    </header>
  );
}

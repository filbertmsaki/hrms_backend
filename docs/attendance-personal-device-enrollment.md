# Personal-phone attendance enrollment

Mobile attendance uses one approved phone per employee. The Android app asks for a strong device biometric before each punch and no longer captures an attendance selfie. The operating system confirms that an enrolled biometric authenticated; it does not disclose which finger or face was used.

## First phone

1. The employee signs in on their own phone, enrolls a supported face or fingerprint in Android, and taps Check in or Check out.
2. The app sends a device enrollment request. The punch is held back while the request is pending. The app displays the device identifier.
3. An attendance administrator opens **Attendance → Mobile punches → Mobile app device registrations**, verifies the employee and compares the identifier shown on the phone, then approves the request.
4. The employee taps the punch button again. The phone prompts for biometrics and the backend accepts the punch only from the approved employee–device pair.

## Replacement or shared phone

An employee may sign in on another phone, but that phone cannot punch until approved. A second request remains pending while the employee has an active approved phone. The administrator records a reason to release the old phone, then approves the new request. The release and approval are audited separately. A phone approved for one employee cannot be approved for another until released.

Offline punches may be queued only if the phone was previously confirmed approved and the active policy permits offline punches. They are reviewed when synchronized; a release before synchronization causes the backend to reject them.

## Identity boundary

Approval establishes the employee–phone relationship through the administrator's identity check. Android biometrics verify access to that phone, not the employee's legal identity. Administrators should verify the phone in person and keep its screen lock and enrolled biometrics under the employee's control. The current client prompt is local; the API validates the approved device identifier, not a hardware-backed biometric signature. Treat rooted devices or stolen account credentials as separate security risks.

# Security

Please report a problem privately, with GitHub's **Report a vulnerability** on the Security page of this repository. Say how to repeat it. Do not open an issue.

**Most interesting:** an agent that acts as the person, an agent that starts another agent or gives itself permission to give tasks, agent text that creates controls, opens links or loads resources, or a change of somebody's settings outside Sona.

**Known:** agents run as you, in terminals, with the permissions that their own programs ask you for. Sona does not confine them, and one that may change your files can also change Sona's records in `~/.sona`. What Elastic Message does not stop is written in [its own documents](https://github.com/alikarim/elasticmessage/blob/main/specs/04-security.md).

A problem of Code - OSS that Sona did not change belongs to [Microsoft](https://github.com/microsoft/vscode/security); tell us too, so that we take over the correction. This is a developer preview: only the latest version is corrected.

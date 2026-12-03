# AWS demo deployment preparation

Contract for `deploy/aws/` Terraform and host release tooling (prepared, not performed).
Moved unchanged from `AGENTS.md` (lines 582–592, 597–601 before the split); only headings changed.
The rules in `AGENTS.md` apply as well.

## FLH-084 AWS demo deployment preparation

- `deploy/aws/` prepares (does not perform) the read-only public demo on one EC2
  instance: Terraform with region/architecture/instance type/AMI as variables,
  no security-group ingress (egress 443 only), Session Manager access with AWS's
  minimal instance policy plus `s3:GetObject` on the private artifact bucket's
  `releases/*`, IMDSv2, encrypted gp3, no credentials or URLs in user-data/state.
- `deploy/aws/host/flh-release` installs a CANDIDATE package only after the
  operator-supplied tarball SHA-256, tar-safety and `validate-release.sh` pass,
  switches `current` atomically, and requires the live
  `/knowledge-library/demo` identity to match the release; otherwise it restores
  the previous release. The unit binds 127.0.0.1 with an empty
  `HTTP_ALLOWED_HOSTS`; DNS (Namecheap) and public exposure stay frozen.
- FLH-085: the committed `.terraform.lock.hcl` pins hashicorp/aws 6.69.1 for
  linux/darwin amd64+arm64 and windows amd64; do not `-upgrade` it unasked.
  User data is `deploy/aws/host/cloud-config.yaml.tftpl`;
  `scripts/validation/flh084/render_cloud_config.sh` renders it offline.
  Intended operation is continuous.

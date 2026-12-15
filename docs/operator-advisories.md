# Operator advisories

Sunrise hides optional notices about cloud setup by default. These notices
explain deployment choices or missing capabilities that a project user
generally cannot change. They are separate from operation errors, retry
instructions, and required access or capability checks.

Set `SUNRISE_OPERATOR_ADVISORIES` in the Sunrise runtime environment to:

| Value                       | Visible advisories    |
| --------------------------- | --------------------- |
| Unset, empty, or `off`      | None                  |
| `all`                       | Every advisory group  |
| Comma-separated group names | Only the named groups |

Use `SUNRISE_OPERATOR_ADVISORIES_<REGION>` to replace the deployment setting in
one region. A region ID uses the same suffix rules as
`SUNRISE_DISABLED_SERVICES_<REGION>`: uppercase the ID and replace runs of
non-alphanumeric characters with underscores. For example, `Region-One`
becomes `REGION_ONE`, and `RegionTwo` becomes `REGIONTWO`.

```dotenv
SUNRISE_OPERATOR_ADVISORIES=networking
SUNRISE_OPERATOR_ADVISORIES_REGION_ONE=networking,object-storage
SUNRISE_OPERATOR_ADVISORIES_REGIONTWO=off
```

In this example, Region-One shows both groups, RegionTwo shows none, and all
other regions show only Networking advisories. Restart the Sunrise deployment
after changing these settings. Unknown groups and duplicate region overrides
are rejected at startup.

| Group            | Notices                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------------- |
| `networking`     | Neutron does not advertise floating IP port forwarding, conntrack helpers, or atomic static route changes. |
| `object-storage` | S3 direct browser mode uses the RGW endpoint and requires compatible CORS.                                 |

This setting only controls the notices listed above. It does not enable
extensions, change access, or switch Object Storage browser modes. For
example, existing static routes stay visible as read-only when atomic
changes are unsupported, and S3 connection errors still show recovery actions.

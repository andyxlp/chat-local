# Easy MCP capability inventory

Read-only comparison of the inert Easy MCP v2.3.1 snapshot at `2c94bed8be2594b0759e9bee04b62b205c564fe4`. The approved behavior for each F-ID is in [Feature parity](../FEATURE_PARITY.md).

| IDs | Original surface | Delivery phase |
|---|---|---|
| F01–F08 | read_file, read_files, write_file, write_files, edit_file, list_directory, search_files, get_file_info | 1; richer pagination/chunking in 5 |
| F09–F13 | execute_command, start_job, job_status, stop_job, list_jobs | 2 |
| F14–F16 | git_status, git_diff, fetch_url | 2 |
| F17–F18 | get_current_project, set_project | 1 for grant and selection semantics; native picker in 4 |
| F19–F20 | Dashboard, folder picker and launcher | 4 |
| F21 | Local, Tailscale and Cloudflare tunnel setup | 3; one stable provider |
| F22–F23 | MCP RPC/transport and OAuth | 0 protocol spike; 1 protected implementation; 3 reconnect |
| F24–F25 | Activity, mode switches and folder protection | 1 policy/audit; 3 reachability; 4 local display |
| F26 | Upstream update notice | 5 |
| F27–F28 | New security status and exact local approval workflow | 2 |
| F29–F30 | New structured results, chunking/binary access and job progress | 2 core results/jobs; 5 enhancements |

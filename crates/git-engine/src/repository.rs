use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::commit::ensure_identity;
use crate::error::{GitError, GitResult};
use crate::executor::GitExecutor;
use crate::refs::validate_branch_name;

/// Location details of an opened repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryLocation {
    /// Root of the working tree.
    pub root: PathBuf,
    /// Absolute Git directory. For linked worktrees this is not `<root>/.git`.
    pub git_dir: PathBuf,
    /// Directory shared by all worktrees (refs, config, objects).
    pub common_dir: PathBuf,
    /// Whether `root` is a linked worktree rather than the main working tree.
    pub is_linked_worktree: bool,
}

/// Resolves the repository containing `path` using Git itself, so `.git` files,
/// linked worktrees and other layouts are handled exactly the way Git handles them.
pub fn discover(git: &GitExecutor, path: &Path) -> GitResult<RepositoryLocation> {
    if !path.is_dir() {
        return Err(GitError::InvalidPath(path.to_path_buf()));
    }

    let output: std::process::Output = git.run_unchecked(
        path,
        [
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-dir",
            "--git-common-dir",
        ],
        None,
    )?;

    if !output.status.success() {
        let stderr: String = String::from_utf8_lossy(&output.stderr).into_owned();
        if stderr.contains("not a git repository") {
            return Err(GitError::NotARepository(path.to_path_buf()));
        }
        if stderr.contains("must be run in a work tree") {
            let bare: String = git.run_text(path, ["rev-parse", "--is-bare-repository"])?;
            return Err(GitError::InvalidRequest(if bare.trim() == "true" {
                format!(
                    "'{}' is a bare repository: it has the history but no files. RustGit works \
                     with repositories that have files; clone this one to get them.",
                    path.display()
                )
            } else {
                format!(
                    "'{}' belongs to Git itself. Choose the folder that has your files.",
                    path.display()
                )
            }));
        }
        return Err(GitError::CommandFailed {
            command: "rev-parse".to_owned(),
            exit_code: output.status.code(),
            stderr: stderr.trim().to_owned(),
        });
    }

    let stdout: String = String::from_utf8_lossy(&output.stdout).into_owned();
    let mut lines = stdout.lines();
    let mut next = |field: &str| -> GitResult<PathBuf> {
        lines
            .next()
            .filter(|line: &&str| !line.is_empty())
            .map(PathBuf::from)
            .ok_or_else(|| GitError::Parse {
                command: "rev-parse".to_owned(),
                detail: format!("missing {field}"),
            })
    };
    let root: PathBuf = next("toplevel")?;
    let git_dir: PathBuf = next("git-dir")?;
    let common_dir: PathBuf = next("git-common-dir")?;

    Ok(RepositoryLocation {
        is_linked_worktree: normalize(&git_dir) != normalize(&common_dir),
        root,
        git_dir,
        common_dir,
    })
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct InitOptions {
    pub initial_branch: Option<String>,
    pub description: Option<String>,
    pub readme: bool,
    pub gitignore_template: Option<String>,
    pub license_template: Option<String>,
}

fn gitignore_text(template: &str) -> Option<&'static str> {
    match template.to_lowercase().as_str() {
        "node" => Some("node_modules/\ndist/\nbuild/\n.env\n.env.local\n*.log\ncoverage/\n"),
        "rust" => Some("/target/\n**/*.rs.bk\n*.exe\n*.pdb\n"),
        "python" => Some("__pycache__/\n*.py[cod]\nbuild/\ndist/\n.venv/\nenv/\n*.egg-info/\n"),
        "go" => Some("bin/\n*.exe\n*.out\n*.test\n"),
        "c++" | "cpp" => Some("*.o\n*.obj\n*.exe\n*.out\nbuild/\nbin/\n"),
        "java" => Some("*.class\n*.jar\n*.war\ntarget/\nbuild/\n.gradle/\n"),
        "general" => Some(".DS_Store\nThumbs.db\n.vscode/\n.idea/\n*.log\n*.tmp\n"),
        _ => None,
    }
}

fn license_text(spdx: &str, year: u32, author: &str) -> Option<String> {
    match spdx.to_lowercase().as_str() {
        "mit" => Some(format!(
            "MIT License\n\nCopyright (c) {year} {author}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the \"Software\"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.\n"
        )),
        "apache-2.0" | "apache" => Some(format!(
            "Copyright {year} {author}\n\nLicensed under the Apache License, Version 2.0 (the \"License\");\nyou may not use this file except in compliance with the License.\nYou may obtain a copy of the License at\n\n    http://www.apache.org/licenses/LICENSE-2.0\n\nUnless required by applicable law or agreed to in writing, software distributed under the License is distributed on an \"AS IS\" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.\nSee the License for the specific language governing permissions and limitations under the License.\n"
        )),
        "bsd-3-clause" | "bsd" => Some(format!(
            "Copyright (c) {year}, {author}\nAll rights reserved.\n\nRedistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:\n\n1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.\n2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.\n3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.\n\nTHIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS \"AS IS\" AND ANY EXPRESS OR IMPLIED WARRANTIES ARE DISCLAIMED.\n"
        )),
        "gpl-3.0" | "gpl-3.0-or-later" | "gpl" => Some(format!(
            "Copyright (C) {year} {author}\n\nThis program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.\n\nThis program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.\n\nYou should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.\n"
        )),
        "unlicense" => Some(
            "This is free and unencumbered software released into the public domain.\n\nAnyone is free to copy, modify, publish, use, compile, sell, or distribute this software, either in source code form or as a compiled binary, for any purpose, commercial or non-commercial, and by any means.\n".to_owned()
        ),
        _ => None,
    }
}

const README: &str = "README.md";
const GITIGNORE: &str = ".gitignore";
const LICENSE: &str = "LICENSE";

/// The files `init_with_options` writes for these options.
fn starter_files(options: &InitOptions) -> Vec<&'static str> {
    let gitignore: bool = options
        .gitignore_template
        .as_deref()
        .and_then(gitignore_text)
        .is_some();
    let license: bool = options
        .license_template
        .as_deref()
        .is_some_and(|template: &str| license_text(template, 0, "").is_some());
    [
        (options.readme, README),
        (gitignore, GITIGNORE),
        (license, LICENSE),
    ]
    .into_iter()
    .filter_map(|(wanted, name)| wanted.then_some(name))
    .collect()
}

/// A folder may already hold a project. Nothing in it is ever replaced: a
/// repository is left as it is, and a file that is there stays there.
fn ensure_nothing_is_replaced(path: &Path, files: &[&str]) -> GitResult<()> {
    // `symlink_metadata` also sees a dangling link, which a write would follow.
    let taken = |name: &str| path.join(name).symlink_metadata().is_ok();
    if taken(".git") {
        return Err(GitError::AlreadyExists(format!(
            "'{}' is already a Git repository. Open it instead of creating a new one.",
            path.display()
        )));
    }
    let existing: Vec<&str> = files
        .iter()
        .copied()
        .filter(|name: &&str| taken(name))
        .collect();
    if existing.is_empty() {
        return Ok(());
    }
    Err(GitError::AlreadyExists(format!(
        "'{}' already has its own {}. Leave {} out to keep yours, or choose another folder.",
        path.display(),
        existing.join(" and "),
        if existing.len() == 1 { "it" } else { "them" },
    )))
}

/// Writes a file that must not exist yet.
fn write_new(path: PathBuf, content: &str) -> GitResult<()> {
    let mut file: std::fs::File = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    file.write_all(content.as_bytes())?;
    Ok(())
}

/// Verifies that `target` does not exist or is an empty directory.
///
/// Uses `symlink_metadata` so regular files return `AlreadyExists` (instead of
/// an `ENOTDIR` I/O error from `read_dir`) and dangling symlinks are caught
/// without following them. Returns `true` when an empty directory already exists.
pub(crate) fn ensure_empty_or_absent_dir(target: &Path) -> GitResult<bool> {
    let meta: std::fs::Metadata = match std::fs::symlink_metadata(target) {
        Ok(meta) => meta,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    if meta.file_type().is_symlink() {
        return Err(GitError::AlreadyExists(format!(
            "'{}' already exists as a symbolic link.",
            target.display()
        )));
    }
    if !meta.is_dir() {
        return Err(GitError::AlreadyExists(format!(
            "'{}' already exists and is not a folder.",
            target.display()
        )));
    }
    if std::fs::read_dir(target)?.next().is_some() {
        return Err(GitError::AlreadyExists(format!(
            "'{}' is already there and is not empty.",
            target.display()
        )));
    }
    Ok(true)
}

/// Returns ancestor directories of `path` that do not exist yet, outermost first.
fn missing_dirs(path: &Path) -> Vec<PathBuf> {
    let mut missing: Vec<PathBuf> = path
        .ancestors()
        .take_while(|ancestor: &&Path| {
            !ancestor.as_os_str().is_empty()
                && matches!(ancestor.symlink_metadata(), Err(error) if error.kind() == ErrorKind::NotFound)
        })
        .map(Path::to_path_buf)
        .collect();
    missing.reverse();
    missing
}

/// Returns the UTC Gregorian calendar year for a Unix timestamp in seconds.
///
/// Uses Howard Hinnant's `civil_from_days` conversion so leap years and century
/// boundaries are exact without pulling in a date crate.
fn utc_year(unix_secs: u64) -> u32 {
    let days: i64 = (unix_secs / 86_400) as i64;
    let z: i64 = days + 719_468;
    let era: i64 = z.div_euclid(146_097);
    let doe: u64 = z.rem_euclid(146_097) as u64;
    let yoe: u64 = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y: i64 = (yoe as i64) + era * 400;
    let doy: u64 = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp: u64 = (5 * doy + 2) / 153;
    let month: u64 = if mp < 10 { mp + 3 } else { mp - 9 };
    let year: i64 = y + i64::from(month <= 2);
    u32::try_from(year).unwrap_or(1970)
}

/// Initializes a new repository at `path` with optional starter files and description.
pub fn init_with_options(
    git: &GitExecutor,
    path: &Path,
    options: &InitOptions,
) -> GitResult<RepositoryLocation> {
    let files: Vec<&'static str> = starter_files(options);
    ensure_nothing_is_replaced(path, &files)?;
    let branch: &str = options.initial_branch.as_deref().unwrap_or("main");
    let validation_cwd: PathBuf = path
        .ancestors()
        .find(|ancestor: &&Path| ancestor.is_dir())
        .map(Path::to_path_buf)
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(std::env::temp_dir);
    // Validate branch name and commit identity before creating any directories
    // so rejected requests never leave empty folders behind.
    validate_branch_name(git, &validation_cwd, branch)?;
    if !files.is_empty() {
        ensure_identity(git, &validation_cwd)?;
    }

    let created_dirs: Vec<PathBuf> = missing_dirs(path);
    if let Err(error) = std::fs::create_dir_all(path) {
        for dir in created_dirs.iter().rev() {
            let _ = std::fs::remove_dir(dir);
        }
        return Err(error.into());
    }

    let mut created_git: bool = false;
    let mut created_files: Vec<PathBuf> = Vec::new();
    let result: GitResult<RepositoryLocation> = (|| {
        let branch_arg: String = format!("--initial-branch={branch}");
        git.run(path, ["init", branch_arg.as_str()], None)?;
        created_git = true;

        if let Some(desc) = &options.description {
            let trimmed = desc.trim();
            if !trimmed.is_empty() {
                let _ = std::fs::write(path.join(".git").join("description"), trimmed);
            }
        }

        let repo_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("repository");

        if options.readme {
            let content = if let Some(desc) = &options.description {
                let trimmed = desc.trim();
                if !trimmed.is_empty() {
                    format!("# {repo_name}\n\n{trimmed}\n")
                } else {
                    format!("# {repo_name}\n")
                }
            } else {
                format!("# {repo_name}\n")
            };
            let readme_path: PathBuf = path.join(README);
            write_new(readme_path.clone(), &content)?;
            created_files.push(readme_path);
        }

        if let Some(content) = options
            .gitignore_template
            .as_deref()
            .and_then(gitignore_text)
        {
            let gitignore_path: PathBuf = path.join(GITIGNORE);
            write_new(gitignore_path.clone(), content)?;
            created_files.push(gitignore_path);
        }

        if let Some(template) = &options.license_template {
            let author = git
                .run(path, ["config", "user.name"], None)
                .ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Contributor".to_owned());
            let secs = std::time::SystemTime::now()
                .duration_since(std::time::SystemTime::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let year: u32 = utc_year(secs);
            if let Some(content) = license_text(template, year, &author) {
                let license_path: PathBuf = path.join(LICENSE);
                write_new(license_path.clone(), &content)?;
                created_files.push(license_path);
            }
        }

        if !files.is_empty() {
            let mut args: Vec<&str> = vec!["--literal-pathspecs", "add", "--"];
            args.extend(files);
            git.run(path, args, None)?;
            git.run(path, ["commit", "-m", "Initial commit"], None)?;
        }

        discover(git, path)
    })();

    if result.is_err() {
        if let Some(root_created) = created_dirs.first() {
            let _ = std::fs::remove_dir_all(root_created);
        } else {
            for file in &created_files {
                let _ = std::fs::remove_file(file);
            }
            if created_git {
                let _ = std::fs::remove_dir_all(path.join(".git"));
            }
        }
    }
    result
}

/// Initializes a new repository at `path`, creating the directory if needed.
pub fn init(git: &GitExecutor, path: &Path, initial_branch: &str) -> GitResult<RepositoryLocation> {
    init_with_options(
        git,
        path,
        &InitOptions {
            initial_branch: Some(initial_branch.to_owned()),
            ..Default::default()
        },
    )
}

fn normalize(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_exact_utc_year_across_boundaries() {
        assert_eq!(utc_year(0), 1970);
        assert_eq!(utc_year(951_782_400), 2000); // 2000-02-29T00:00:00Z
        assert_eq!(utc_year(951_868_800), 2000); // 2000-03-01T00:00:00Z
        assert_eq!(utc_year(1_735_689_599), 2024); // 2024-12-31T23:59:59Z
        assert_eq!(utc_year(1_735_689_600), 2025); // 2025-01-01T00:00:00Z
    }
}

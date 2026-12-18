use std::{fs, path::Path};

use verre_agent_api::Result;
use verre_proto::rpc::{FilePreviewContent, VisualizationResult};

use super::{bad_request, files, read_file, read_preview, valid_preview_path};

// A gallery may contain several base64 screenshots. Ordinary file previews keep their smaller cap.
const HTML_LIMIT: usize = 8 * 1024 * 1024;

fn relative_to<'a>(path: &'a Path, root: &Path) -> Option<&'a Path> {
    let prefix = files::lexical(root)?;
    files::lexical(path)?.starts_with(&prefix).then(|| {
        let mut parts = path.components();
        parts.by_ref().take(prefix.len()).for_each(drop);
        parts.as_path()
    })
}

fn thread_file(relative: &Path, id: &str) -> bool {
    let mut parts = relative.iter();
    for width in [4, 2, 2] {
        let Some(value) = parts.next().and_then(|part| part.to_str()) else {
            return false;
        };
        if value.len() != width || !value.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }
    parts.next().and_then(|part| part.to_str()) == Some(id) && parts.next().is_some()
}

fn kit(home: &Path) -> Option<(String, String)> {
    // Use the installed kit only inside the sandbox. Never load code from a project as the host.
    for market in ["openai-curated-remote", "openai-bundled"] {
        let base = home.join("plugins/cache").join(market).join("visualize");
        let Ok(dir) = files::reject_links_under(home, &base) else {
            continue;
        };
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        let mut versions = entries.flatten().filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let mut fields = name.split('.');
            let version: [u32; 3] = [
                fields.next()?.parse().ok()?,
                fields.next()?.parse().ok()?,
                fields.next()?.parse().ok()?,
            ];
            fields.next().is_none().then_some((version, name))
        }).collect::<Vec<_>>();
        versions.sort_unstable();
        for (_, version) in versions.iter().rev().take(3) {
            let asset = |name: &str| {
                let file = format!("plugins/cache/{market}/visualize/{version}/skills/visualize/assets/{name}");
                match read_file(Some(home), &file, true).ok()?.content {
                    FilePreviewContent::Text { text, truncated: false, .. } => Some(text),
                    _ => None,
                }
            };
            if let (Some(css), Some(html)) = (asset("visualize.css"), asset("visualize.html")) {
                if html.contains("<!--__INLINE_VISUALIZATION_FRAGMENT__-->") {
                    return Some((css, html));
                }
            }
        }
    }
    None
}

pub(crate) fn read_visualization(
    cwd: Option<&Path>,
    codex_home: Option<&Path>,
    native_id: Option<&str>,
    raw: &str,
) -> Result<VisualizationResult> {
    let path = Path::new(raw);
    let extension = path.extension().and_then(|ext| ext.to_str()).unwrap_or_default().to_ascii_lowercase();
    let html = matches!(extension.as_str(), "htm" | "html");
    if !valid_preview_path(path)
        || !(html || matches!(extension.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg"))
    {
        return Err(bad_request("Invalid visualization file"));
    }

    let outside = || bad_request("Path is outside the conversation");
    let target = if path.is_relative() {
        cwd.ok_or_else(outside)?.join(path)
    } else {
        path.to_owned()
    };
    let visual_root = codex_home.map(|home| home.join("visualizations"));
    let (root, relative) = match visual_root.as_deref().and_then(|root| relative_to(&target, root)) {
        Some(file) => {
            if !native_id.is_some_and(|id| thread_file(file, id)) {
                return Err(outside());
            }
            let home = codex_home.ok_or_else(outside)?;
            (home, relative_to(&target, home).ok_or_else(outside)?)
        }
        None => {
            let cwd = cwd.ok_or_else(outside)?;
            (cwd, relative_to(&target, cwd).ok_or_else(outside)?)
        }
    };
    let root = files::directory(root)?;
    let content = read_preview(
        Some(&root),
        relative.to_str().ok_or_else(outside)?,
        true,
        if html { HTML_LIMIT } else { super::TEXT_LIMIT },
    )?.content;
    let (stylesheet, runtime) = if html && matches!(content, FilePreviewContent::Text { truncated: false, .. }) {
        codex_home.and_then(kit).unzip()
    } else {
        (None, None)
    };
    Ok(VisualizationResult { content, stylesheet, runtime })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scoped_visualizations() {
        let temp = tempfile::tempdir().unwrap();
        let home = files::normalize(temp.path());
        let cwd = home.join("project");
        let folder = home.join("visualizations/2026/12/15/one");
        fs::create_dir_all(&cwd).unwrap();
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join("gallery.html");
        let html = "<div></div>".repeat(50_000);
        fs::write(&file, &html).unwrap();
        fs::write(cwd.join("preview.html"), &html).unwrap();
        let read = |p: &str, id| read_visualization(Some(&cwd), Some(&home), id, p);
        let absolute = file.to_str().unwrap();
        for p in [absolute, "preview.html", cwd.join("preview.html").to_str().unwrap()] {
            assert!(matches!(read(p, Some("one")).unwrap().content,
                FilePreviewContent::Text { text, truncated: false, .. } if text == html));
        }
        assert!(read(absolute, None).is_err());
        assert!(read(absolute, Some("other")).is_err());
        assert!(read_visualization(Some(&home), Some(&home), Some("other"), absolute).is_err());
        for path in ["../project/preview.html", ".git/preview.html", "config.toml"] {
            assert!(read(path, Some("one")).is_err());
        }
        assert!(matches!(read_file(Some(&cwd), "preview.html", true).unwrap().content,
            FilePreviewContent::Text { truncated: true, .. }));
        fs::write(cwd.join("large.html"), vec![b'x'; HTML_LIMIT + 1]).unwrap();
        assert!(matches!(read("large.html", None).unwrap().content,
            FilePreviewContent::Text { truncated: true, .. }));
    }
}

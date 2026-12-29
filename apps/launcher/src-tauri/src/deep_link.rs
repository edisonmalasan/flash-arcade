use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DesktopRunner {
    PpapiKiosk,
    FlashProjector,
    AdobeAir,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeepLinkLaunch {
    pub title_slug: String,
    pub ticket: String,
    pub origin: String,
    pub runner: DesktopRunner,
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn is_valid_slug(slug: &str) -> bool {
    !slug.is_empty()
        && slug.len() <= 64
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && !slug.contains("--")
}

pub fn is_allowed_play_origin(origin: &str, play_subdomain_suffix: &str) -> bool {
    let rest = if let Some(s) = origin.strip_prefix("https://") {
        s
    } else if let Some(s) = origin.strip_prefix("http://") {
        s
    } else {
        return false;
    };
    let host_port = rest.split('/').next().unwrap_or("");
    let host = host_port.split(':').next().unwrap_or("").to_ascii_lowercase();
    let suffix = format!(".{}", play_subdomain_suffix.trim_start_matches('.').to_ascii_lowercase());
    if !host.ends_with(&suffix) {
        return false;
    }
    let slug_label = &host[..host.len() - suffix.len()];
    is_valid_slug(slug_label)
}

pub fn parse_deep_link(raw: &str, play_subdomain_suffix: &str) -> Result<DeepLinkLaunch, String> {
    let rest = raw
        .strip_prefix("flasharcade://launch?")
        .ok_or_else(|| "Unsupported deep link scheme or host".to_string())?;

    let mut params = HashMap::new();
    for pair in rest.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            params.insert(k.to_string(), percent_decode(v));
        }
    }

    let title_slug = params
        .get("title")
        .cloned()
        .ok_or_else(|| "Missing title parameter".to_string())?;
    if !is_valid_slug(&title_slug) {
        return Err("Invalid title slug".to_string());
    }

    let ticket = params
        .get("ticket")
        .cloned()
        .ok_or_else(|| "Missing ticket parameter".to_string())?;
    if ticket.len() < 16 {
        return Err("Invalid Launch Ticket length".to_string());
    }

    let origin = params
        .get("origin")
        .cloned()
        .ok_or_else(|| "Missing origin parameter".to_string())?;
    if !is_allowed_play_origin(&origin, play_subdomain_suffix) {
        return Err(format!("Origin '{}' is not an allowed *.{} host", origin, play_subdomain_suffix));
    }

    let runner = match params.get("runner").map(|s| s.as_str()) {
        Some("ppapi-kiosk") => DesktopRunner::PpapiKiosk,
        Some("flash-projector") => DesktopRunner::FlashProjector,
        Some("adobe-air") => DesktopRunner::AdobeAir,
        _ => return Err("Unsupported desktop runner".to_string()),
    };

    Ok(DeepLinkLaunch {
        title_slug,
        ticket,
        origin,
        runner,
    })
}

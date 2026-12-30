//! Pure-Rust (stdlib-only) RuntimeManifest v1 parser, validator, and staged binary verifier.
//!
//! Zero external crates are used so `cargo check --tests` succeeds offline and without native
//! build tools. External runtime binaries remain outside Git (ADR 0003 & ADR 0012).

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::deep_link::DesktopRunner;
use crate::runtime::{inspect_runtime_status, runner_executable, runner_id, RuntimeStatus};
use crate::sha256::{sha256_hex, verify_sha256};

pub const RUNTIME_MANIFEST_SCHEMA_VERSION: u32 = 1;
const MAX_JSON_DEPTH: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeArtifactEntry {
    pub runner: DesktopRunner,
    pub runner_id: &'static str,
    pub version: String,
    pub download_url: String,
    pub sha256: String,
    pub size_bytes: u64,
    pub executable_relative_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeManifest {
    pub schema_version: u32,
    pub runtimes: BTreeMap<String, RuntimeArtifactEntry>,
}

impl RuntimeManifest {
    pub fn entry_for(&self, runner: &DesktopRunner) -> Option<&RuntimeArtifactEntry> {
        self.runtimes.get(runner_id(runner))
    }
}

pub fn parse_desktop_runner_id(id: &str) -> Result<DesktopRunner, String> {
    match id {
        "ppapi-kiosk" => Ok(DesktopRunner::PpapiKiosk),
        "flash-projector" => Ok(DesktopRunner::FlashProjector),
        "adobe-air" => Ok(DesktopRunner::AdobeAir),
        other => Err(format!(
            "Unsupported runtime '{}' in manifest (allowed: ppapi-kiosk, flash-projector, adobe-air)",
            other
        )),
    }
}

pub fn validate_download_url(raw: &str) -> Result<String, String> {
    if raw.is_empty() {
        return Err("downloadUrl must not be empty".to_string());
    }
    if raw.bytes().any(|b| b.is_ascii_control() || b.is_ascii_whitespace()) {
        return Err("downloadUrl must not contain whitespace or control characters".to_string());
    }

    let (is_https, rest) = if let Some(s) = raw.strip_prefix("https://") {
        (true, s)
    } else if let Some(s) = raw.strip_prefix("http://") {
        (false, s)
    } else {
        return Err(format!(
            "downloadUrl '{}' must use https:// (or http://localhost / http://127.0.0.1 for local dev)",
            raw
        ));
    };

    let authority_end = rest
        .find(|c| c == '/' || c == '?' || c == '#')
        .unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() {
        return Err(format!("downloadUrl '{}' is missing a host", raw));
    }
    if authority.contains('@') {
        return Err(format!("downloadUrl '{}' must not contain userinfo (@)", raw));
    }

    let (host, port_opt) = match authority.split_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (authority, None),
    };
    if host.is_empty() {
        return Err(format!("downloadUrl '{}' is missing a host", raw));
    }
    if let Some(port_str) = port_opt {
        if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!("downloadUrl '{}' has an invalid port '{}'", raw, port_str));
        }
        let port: u16 = port_str
            .parse()
            .map_err(|_| format!("downloadUrl '{}' has an out-of-range port '{}'", raw, port_str))?;
        if port == 0 {
            return Err(format!("downloadUrl '{}' port must be between 1 and 65535", raw));
        }
    }

    if !is_https {
        let host_lower = host.to_ascii_lowercase();
        if host_lower != "localhost" && host_lower != "127.0.0.1" {
            return Err(format!(
                "Insecure HTTP downloadUrl '{}' is forbidden; use HTTPS (only http://localhost and http://127.0.0.1 are allowed for local dev)",
                raw
            ));
        }
    }

    Ok(raw.to_string())
}

pub fn validate_sha256_hex(raw: &str) -> Result<String, String> {
    if raw.len() != 64 || !raw.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!(
            "Invalid sha256 '{}': expected exactly 64 hexadecimal characters",
            raw
        ));
    }
    Ok(raw.to_ascii_lowercase())
}

pub fn validate_executable_relative_path(raw: &str) -> Result<String, String> {
    if raw.is_empty() {
        return Err("executableRelativePath must not be empty".to_string());
    }
    if raw.bytes().any(|b| b.is_ascii_control()) {
        return Err("executableRelativePath must not contain control characters".to_string());
    }
    if raw.starts_with('/') || raw.starts_with('\\') {
        return Err(format!(
            "executableRelativePath '{}' must be relative, not absolute",
            raw
        ));
    }
    if raw.ends_with('/') || raw.ends_with('\\') {
        return Err(format!(
            "executableRelativePath '{}' must reference a file, not a directory",
            raw
        ));
    }
    if raw.contains(':') {
        return Err(format!(
            "executableRelativePath '{}' must not contain ':' (drive prefixes and alternate data streams are forbidden)",
            raw
        ));
    }

    let mut normalized_parts = Vec::new();
    for segment in raw.split(|c| c == '/' || c == '\\') {
        if segment.is_empty() {
            return Err(format!(
                "executableRelativePath '{}' must not contain empty path segments",
                raw
            ));
        }
        if segment == "." || segment == ".." {
            return Err(format!(
                "executableRelativePath '{}' must not contain path traversal segment '{}'",
                raw, segment
            ));
        }
        normalized_parts.push(segment);
    }

    Ok(normalized_parts.join("/"))
}

pub fn resolve_safe_runtime_path(runtime_root: &Path, normalized_rel: &str) -> Result<PathBuf, String> {
    let validated = validate_executable_relative_path(normalized_rel)?;
    let mut full = runtime_root.to_path_buf();
    for segment in validated.split('/') {
        full.push(segment);
    }
    Ok(full)
}

pub fn parse_runtime_manifest(json_str: &str) -> Result<RuntimeManifest, String> {
    let mut parser = JsonParser::new(json_str);
    let root = parser.parse_value(0)?;
    parser.skip_ws();
    if !parser.is_eof() {
        return Err("Unexpected trailing characters after JSON manifest".to_string());
    }

    let root_obj = root
        .as_object()
        .ok_or_else(|| "RuntimeManifest root must be a JSON object".to_string())?;

    let schema_version = match root_obj.get("schemaVersion") {
        Some(JsonValue::Number(n)) => {
            let v: u32 = (*n)
                .try_into()
                .map_err(|_| "schemaVersion must be a positive 32-bit integer".to_string())?;
            if v != RUNTIME_MANIFEST_SCHEMA_VERSION {
                return Err(format!(
                    "Unsupported RuntimeManifest schemaVersion {} (expected {})",
                    v, RUNTIME_MANIFEST_SCHEMA_VERSION
                ));
            }
            v
        }
        _ => {
            return Err(format!(
                "Missing or invalid schemaVersion (expected {})",
                RUNTIME_MANIFEST_SCHEMA_VERSION
            ))
        }
    };

    let runtimes_obj = root_obj
        .get("runtimes")
        .and_then(JsonValue::as_object)
        .ok_or_else(|| "RuntimeManifest must contain a 'runtimes' object".to_string())?;

    let mut runtimes = BTreeMap::new();
    for (key, value) in runtimes_obj {
        let runner = parse_desktop_runner_id(key)?;
        let entry_obj = value
            .as_object()
            .ok_or_else(|| format!("Runtime entry '{}' must be a JSON object", key))?;

        let version = entry_obj
            .get("version")
            .and_then(JsonValue::as_str)
            .ok_or_else(|| format!("Runtime '{}' is missing string field 'version'", key))?;
        if version.trim().is_empty() || version.bytes().any(|b| b.is_ascii_control()) {
            return Err(format!("Runtime '{}' has an invalid 'version'", key));
        }

        let download_url_raw = entry_obj
            .get("downloadUrl")
            .and_then(JsonValue::as_str)
            .ok_or_else(|| format!("Runtime '{}' is missing string field 'downloadUrl'", key))?;
        let download_url = validate_download_url(download_url_raw)
            .map_err(|e| format!("Runtime '{}': {}", key, e))?;

        let sha256_raw = entry_obj
            .get("sha256")
            .and_then(JsonValue::as_str)
            .ok_or_else(|| format!("Runtime '{}' is missing string field 'sha256'", key))?;
        let sha256 =
            validate_sha256_hex(sha256_raw).map_err(|e| format!("Runtime '{}': {}", key, e))?;

        let size_bytes = match entry_obj.get("sizeBytes") {
            Some(JsonValue::Number(n)) if *n > 0 => *n,
            _ => {
                return Err(format!(
                    "Runtime '{}' must have a positive integer 'sizeBytes'",
                    key
                ))
            }
        };

        let rel_path_raw = entry_obj
            .get("executableRelativePath")
            .and_then(JsonValue::as_str)
            .ok_or_else(|| {
                format!(
                    "Runtime '{}' is missing string field 'executableRelativePath'",
                    key
                )
            })?;
        let executable_relative_path = validate_executable_relative_path(rel_path_raw)
            .map_err(|e| format!("Runtime '{}': {}", key, e))?;

        runtimes.insert(
            key.clone(),
            RuntimeArtifactEntry {
                runner: runner.clone(),
                runner_id: runner_id(&runner),
                version: version.to_string(),
                download_url,
                sha256,
                size_bytes,
                executable_relative_path,
            },
        );
    }

    Ok(RuntimeManifest {
        schema_version,
        runtimes,
    })
}

pub fn load_runtime_manifest(path: &Path) -> Result<RuntimeManifest, String> {
    let content = fs::read_to_string(path)
        .map_err(|err| format!("Failed reading runtime manifest '{}': {}", path.display(), err))?;
    parse_runtime_manifest(&content)
}

/// Verifies a staged desktop runtime binary against the parsed RuntimeManifest.
/// Uses `inspect_runtime_status` when the manifest points to the standard runner path.
pub fn verify_runtime_against_manifest(
    runner: &DesktopRunner,
    runtime_root: &Path,
    manifest: &RuntimeManifest,
) -> RuntimeStatus {
    let id = runner_id(runner);
    let default_exec = runner_executable(runner, runtime_root);

    let entry = match manifest.entry_for(runner) {
        Some(e) => e,
        None => {
            return RuntimeStatus {
                runner: runner.clone(),
                runner_id: id,
                executable: default_exec,
                installed: false,
                expected_sha256: None,
                actual_sha256: None,
                verified: false,
                message: format!("Runtime '{}' is not declared in RuntimeManifest v{}.", id, manifest.schema_version),
            };
        }
    };

    let manifest_exec = match resolve_safe_runtime_path(runtime_root, &entry.executable_relative_path) {
        Ok(p) => p,
        Err(err) => {
            return RuntimeStatus {
                runner: runner.clone(),
                runner_id: id,
                executable: default_exec,
                installed: false,
                expected_sha256: Some(entry.sha256.clone()),
                actual_sha256: None,
                verified: false,
                message: format!("Invalid manifest executable path for '{}': {}", id, err),
            };
        }
    };

    if manifest_exec == default_exec {
        let mut status = inspect_runtime_status(runner, runtime_root, Some(&entry.sha256));
        if status.installed && status.verified {
            if let Ok(meta) = fs::metadata(&manifest_exec) {
                if meta.len() != entry.size_bytes {
                    status.verified = false;
                    status.message = format!(
                        "Size mismatch for runtime '{}': expected {} bytes, found {} bytes.",
                        id,
                        entry.size_bytes,
                        meta.len()
                    );
                }
            }
        }
        return status;
    }

    if !manifest_exec.is_file() {
        return RuntimeStatus {
            runner: runner.clone(),
            runner_id: id,
            executable: manifest_exec,
            installed: false,
            expected_sha256: Some(entry.sha256.clone()),
            actual_sha256: None,
            verified: false,
            message: format!(
                "Runtime binary '{}' is not provisioned yet. Run `pnpm assets:provision` with your external runtime archive.",
                id
            ),
        };
    }

    match fs::read(&manifest_exec) {
        Ok(bytes) => {
            let actual = sha256_hex(&bytes);
            let hash_ok = verify_sha256(&bytes, &entry.sha256);
            let size_ok = (bytes.len() as u64) == entry.size_bytes;
            let verified = hash_ok && size_ok;
            let message = if !hash_ok {
                format!(
                    "SHA-256 mismatch for runtime '{}'; launch blocked until verified binary is provisioned.",
                    id
                )
            } else if !size_ok {
                format!(
                    "Size mismatch for runtime '{}': expected {} bytes, found {} bytes.",
                    id,
                    entry.size_bytes,
                    bytes.len()
                )
            } else {
                format!("Runtime '{}' installed and SHA-256 verified.", id)
            };
            RuntimeStatus {
                runner: runner.clone(),
                runner_id: id,
                executable: manifest_exec,
                installed: true,
                expected_sha256: Some(entry.sha256.clone()),
                actual_sha256: Some(actual),
                verified,
                message,
            }
        }
        Err(err) => RuntimeStatus {
            runner: runner.clone(),
            runner_id: id,
            executable: manifest_exec,
            installed: false,
            expected_sha256: Some(entry.sha256.clone()),
            actual_sha256: None,
            verified: false,
            message: format!("Failed reading runtime binary '{}': {}", id, err),
        },
    }
}

pub fn inspect_all_runtimes_with_manifest(
    runtime_root: &Path,
    manifest: &RuntimeManifest,
) -> Vec<RuntimeStatus> {
    vec![
        verify_runtime_against_manifest(&DesktopRunner::PpapiKiosk, runtime_root, manifest),
        verify_runtime_against_manifest(&DesktopRunner::FlashProjector, runtime_root, manifest),
        verify_runtime_against_manifest(&DesktopRunner::AdobeAir, runtime_root, manifest),
    ]
}

// --- Minimal pure-Rust RFC 8259 JSON parser (stdlib only) ---

#[derive(Debug)]
enum JsonValue {
    Null,
    Bool,
    Number(u64),
    Float,
    String(String),
    Array,
    Object(BTreeMap<String, JsonValue>),
}

impl JsonValue {
    fn as_object(&self) -> Option<&BTreeMap<String, JsonValue>> {
        match self {
            JsonValue::Object(map) => Some(map),
            _ => None,
        }
    }

    fn as_str(&self) -> Option<&str> {
        match self {
            JsonValue::String(s) => Some(s.as_str()),
            _ => None,
        }
    }
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            pos: 0,
        }
    }

    fn is_eof(&self) -> bool {
        self.pos >= self.bytes.len()
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn bump(&mut self) -> Option<u8> {
        let b = self.peek()?;
        self.pos += 1;
        Some(b)
    }

    fn skip_ws(&mut self) {
        while let Some(b) = self.peek() {
            if matches!(b, b' ' | b'\t' | b'\r' | b'\n') {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn expect_bytes(&mut self, expected: &[u8]) -> Result<(), String> {
        for &eb in expected {
            match self.bump() {
                Some(b) if b == eb => {}
                _ => return Err(format!("Invalid JSON token at byte {}", self.pos)),
            }
        }
        Ok(())
    }

    fn parse_value(&mut self, depth: usize) -> Result<JsonValue, String> {
        if depth > MAX_JSON_DEPTH {
            return Err("JSON nesting depth exceeded".to_string());
        }
        self.skip_ws();
        match self.peek() {
            Some(b'{') => self.parse_object(depth + 1),
            Some(b'[') => self.parse_array(depth + 1),
            Some(b'"') => self.parse_string().map(JsonValue::String),
            Some(b't') => {
                self.expect_bytes(b"true")?;
                Ok(JsonValue::Bool)
            }
            Some(b'f') => {
                self.expect_bytes(b"false")?;
                Ok(JsonValue::Bool)
            }
            Some(b'n') => {
                self.expect_bytes(b"null")?;
                Ok(JsonValue::Null)
            }
            Some(b'-') | Some(b'0'..=b'9') => self.parse_number(),
            Some(_) => Err(format!("Unexpected character in JSON at byte {}", self.pos)),
            None => Err("Unexpected end of JSON input".to_string()),
        }
    }

    fn parse_object(&mut self, depth: usize) -> Result<JsonValue, String> {
        self.bump(); // '{'
        self.skip_ws();
        let mut map = BTreeMap::new();
        if self.peek() == Some(b'}') {
            self.bump();
            return Ok(JsonValue::Object(map));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(format!("Expected object key string at byte {}", self.pos));
            }
            let key = self.parse_string()?;
            self.skip_ws();
            if self.bump() != Some(b':') {
                return Err(format!("Expected ':' after object key at byte {}", self.pos));
            }
            let val = self.parse_value(depth)?;
            map.insert(key, val);
            self.skip_ws();
            match self.bump() {
                Some(b',') => continue,
                Some(b'}') => break,
                _ => return Err(format!("Expected ',' or '}}' in object at byte {}", self.pos)),
            }
        }
        Ok(JsonValue::Object(map))
    }

    fn parse_array(&mut self, depth: usize) -> Result<JsonValue, String> {
        self.bump(); // '['
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.bump();
            return Ok(JsonValue::Array);
        }
        loop {
            let _val = self.parse_value(depth)?;
            self.skip_ws();
            match self.bump() {
                Some(b',') => continue,
                Some(b']') => break,
                _ => return Err(format!("Expected ',' or ']' in array at byte {}", self.pos)),
            }
        }
        Ok(JsonValue::Array)
    }

    fn parse_hex4(&mut self) -> Result<u16, String> {
        if self.pos + 4 > self.bytes.len() {
            return Err("Truncated \\uXXXX escape".to_string());
        }
        let s = std::str::from_utf8(&self.bytes[self.pos..self.pos + 4])
            .map_err(|_| "Invalid UTF-8 in \\uXXXX escape".to_string())?;
        self.pos += 4;
        u16::from_str_radix(s, 16).map_err(|_| format!("Invalid hex escape '\\u{}'", s))
    }

    fn parse_string(&mut self) -> Result<String, String> {
        self.bump(); // '"'
        let mut out = Vec::new();
        while let Some(b) = self.bump() {
            match b {
                b'"' => {
                    return String::from_utf8(out)
                        .map_err(|_| "JSON string contained invalid UTF-8".to_string());
                }
                b'\\' => match self.bump() {
                    Some(b'"') => out.push(b'"'),
                    Some(b'\\') => out.push(b'\\'),
                    Some(b'/') => out.push(b'/'),
                    Some(b'b') => out.push(0x08),
                    Some(b'f') => out.push(0x0c),
                    Some(b'n') => out.push(b'\n'),
                    Some(b'r') => out.push(b'\r'),
                    Some(b't') => out.push(b'\t'),
                    Some(b'u') => {
                        let code = self.parse_hex4()?;
                        let ch = if (0xD800..=0xDBFF).contains(&code) {
                            if self.bump() != Some(b'\\') || self.bump() != Some(b'u') {
                                return Err("Expected low surrogate after high surrogate".to_string());
                            }
                            let low = self.parse_hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&low) {
                                return Err("Invalid low surrogate code unit".to_string());
                            }
                            let cp = 0x10000
                                + (((code as u32 - 0xD800) << 10) | (low as u32 - 0xDC00));
                            char::from_u32(cp)
                                .ok_or_else(|| "Invalid Unicode scalar value".to_string())?
                        } else {
                            char::from_u32(code as u32)
                                .ok_or_else(|| "Invalid Unicode scalar value".to_string())?
                        };
                        let mut buf = [0u8; 4];
                        out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                    }
                    _ => return Err(format!("Invalid escape sequence at byte {}", self.pos)),
                },
                0x00..=0x1F => {
                    return Err(format!("Unescaped control character in string at byte {}", self.pos))
                }
                other => out.push(other),
            }
        }
        Err("Unterminated JSON string".to_string())
    }

    fn parse_number(&mut self) -> Result<JsonValue, String> {
        let start = self.pos;
        let is_neg = self.peek() == Some(b'-');
        if is_neg {
            self.bump();
        }
        match self.peek() {
            Some(b'0') => {
                self.bump();
                if matches!(self.peek(), Some(b'0'..=b'9')) {
                    return Err("Leading zeros are not allowed in JSON numbers".to_string());
                }
            }
            Some(b'1'..=b'9') => {
                self.bump();
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.bump();
                }
            }
            _ => return Err(format!("Invalid JSON number at byte {}", self.pos)),
        }
        let mut is_float = false;
        if self.peek() == Some(b'.') {
            is_float = true;
            self.bump();
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err("Invalid fractional part in JSON number".to_string());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.bump();
            }
        }
        if matches!(self.peek(), Some(b'e') | Some(b'E')) {
            is_float = true;
            self.bump();
            if matches!(self.peek(), Some(b'+') | Some(b'-')) {
                self.bump();
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err("Invalid exponent in JSON number".to_string());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.bump();
            }
        }
        if is_neg || is_float {
            return Ok(JsonValue::Float);
        }
        let num_str = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| "Invalid UTF-8 in JSON number".to_string())?;
        let val = num_str
            .parse::<u64>()
            .map_err(|_| format!("JSON integer '{}' out of u64 range", num_str))?;
        Ok(JsonValue::Number(val))
    }
}

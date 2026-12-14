use std::path::Path;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let target = std::env::var("TARGET").expect("Cargo must provide TARGET");
    println!("cargo:rustc-env=ROUTA_TARGET_TRIPLE={target}");
    let target_file = format!("mihomo.{target}.sha256");
    println!("cargo:rerun-if-changed={target_file}");

    let raw = if Path::new(&target_file).is_file() {
        std::fs::read_to_string(&target_file)
            .unwrap_or_else(|e| panic!("failed to read {target_file}: {e}"))
    } else if target.contains("-windows-") {
        println!("cargo:rerun-if-changed=mihomo.sha256");
        std::fs::read_to_string("mihomo.sha256")
            .unwrap_or_else(|e| panic!("failed to read mihomo.sha256: {e}"))
    } else {
        panic!(
            "missing {target_file} for target {target}; run `node scripts/fetch-mihomo.mjs --target {target}` before building routa-procsvc"
        );
    };

    let digest = raw.trim();
    assert!(
        digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()),
        "invalid SHA-256 digest in mihomo sha256 file for {target}: {digest:?}"
    );
    println!("cargo:rustc-env=ROUTA_MIHOMO_SHA256={digest}");
    #[cfg(windows)]
    static_vcruntime::metabuild();
}

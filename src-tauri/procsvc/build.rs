fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    #[cfg(windows)]
    static_vcruntime::metabuild();
}

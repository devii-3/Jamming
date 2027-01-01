    window.addEventListener("DOMContentLoaded", () => {
    const notifBtns = document.querySelectorAll(".notif-btn");

    notifBtns.forEach((btn) => {
        btn.addEventListener("click", (e) => {
        if (e.target.closest(".notif-popup")) {
            e.stopPropagation();
            return;
        }
        e.stopPropagation();
        const popup = btn.querySelector(".notif-popup");
        if (!popup) return;

        // Close any open profile dropdowns and other notification popups first
        document.querySelectorAll(".logo.open").forEach((el) => el.classList.remove("open"));
        document.querySelectorAll(".notif-popup").forEach((p) => {
            if (p !== popup) p.classList.remove("show");
        });

        popup.classList.toggle("show");
        document.body.classList.toggle("blur-active", popup.classList.contains("show"));
        });
    });

    // Close popup & remove blur when clicking anywhere outside
    document.addEventListener("click", () => {
        document.querySelectorAll(".notif-popup").forEach((p) => p.classList.remove("show"));
        document.body.classList.remove("blur-active");
    });
    });
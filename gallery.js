var galleryImages = document.querySelectorAll(".gallery-image");
var galleryDots = document.querySelectorAll(".gallery-dots button");
var galleryIndex = 0;
var galleryTimer = null;

function showGalleryImage(index) {
    galleryIndex = index;
    for (var position = 0; position < galleryImages.length; position++) {
        var active = position === galleryIndex;
        galleryImages[position].classList.toggle("active", active);
        galleryDots[position].classList.toggle("active", active);
        galleryDots[position].setAttribute("aria-current", active ? "true" : "false");
    }
}

function startGalleryTimer() {
    if (galleryTimer !== null) {
        clearInterval(galleryTimer);
    }
    galleryTimer = setInterval(function () {
        showGalleryImage((galleryIndex + 1) % galleryImages.length);
    }, 30000);
}

for (var index = 0; index < galleryDots.length; index++) {
    (function (position) {
        galleryDots[position].addEventListener("click", function () {
            showGalleryImage(position);
            startGalleryTimer();
        });
    })(index);
}

startGalleryTimer();

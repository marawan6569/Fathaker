from django.urls import path, register_converter
from .live_api import RadioEvents, RadioLiveCatalog
from .views import RadiosList, RadioRankUp, RadioRankDown, RadioDetail, RadioLike

app_name = 'radio'


class UnicodeSlugConverter:
    regex = '[-\\w]+'

    def to_python(self, value):
        return value

    def to_url(self, value):
        return value


register_converter(UnicodeSlugConverter, 'uslug')

urlpatterns = [
    path('', RadiosList.as_view(), name="radios_list"),
    path('rank/up/<int:id>/', RadioRankUp.as_view(), name="radio_rank_up"),
    path('rank/down/<int:id>/', RadioRankDown.as_view(), name="radio_rank_down"),
    path('api/catalog/', RadioLiveCatalog.as_view(), name="radio_live_catalog"),
    path('api/events/', RadioEvents.as_view(), name="radio_events"),
    path('api/<uslug:slug>/like/', RadioLike.as_view(), name="radio_like"),
    path('<uslug:slug>/', RadioDetail.as_view(), name="radio_detail"),
]
